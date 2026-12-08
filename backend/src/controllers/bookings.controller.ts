import { Response, NextFunction } from 'express';
import crypto from 'crypto';
import { store } from '../db/store';
import { AuthenticatedRequest } from '../middleware/auth';
import { Booking, PaymentMethod } from '../types';
import { generateOwnerWhatsAppAlert } from '../utils/whatsappNotification';
import { executeCustomerRefund } from './payments.controller';
import {
  getIstNowParts,
  isValidDateString,
  istSlotToEpochMs,
  normalizeIndianPhone,
  roundCurrency,
  sanitizeBookingForResponse,
} from '../utils/validation';

const HOLD_MINUTES = 10;

export const createBooking = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const {
      venueId,
      resourceId: rawResourceId,
      sportSlug,
      date,
      startHour: rawStartHour,
      hours: rawHours = 1,
      playerName,
      playerPhone,
      playersCount: rawPlayersCount = 2,
      paymentMethod: rawPaymentMethod = 'pay_at_venue',
      notes,
    } = req.body;

    if (!venueId || !sportSlug || !date || rawStartHour === undefined || !playerName || !playerPhone) {
      res.status(400).json({
        success: false,
        error: 'Missing required booking fields (venueId, sportSlug, date, startHour, playerName, playerPhone).',
      });
      return;
    }

    if (!isValidDateString(date)) {
      res.status(400).json({ success: false, error: 'Invalid booking date. Expected YYYY-MM-DD.' });
      return;
    }

    const istToday = getIstNowParts().dateStr;
    if (date < istToday) {
      res.status(400).json({ success: false, error: 'Cannot create a booking for a past date.' });
      return;
    }

    const startHour = Number(rawStartHour);
    const hours = Number(rawHours);
    if (!Number.isInteger(startHour) || startHour < 0 || startHour > 23) {
      res.status(400).json({ success: false, error: 'Invalid startHour (must be an integer 0–23).' });
      return;
    }
    if (!Number.isInteger(hours) || hours < 1 || hours > 6) {
      res.status(400).json({ success: false, error: 'Booking duration must be between 1 and 6 hours.' });
      return;
    }

    const cleanName = String(playerName).trim();
    if (cleanName.length < 2 || cleanName.length > 80) {
      res.status(400).json({ success: false, error: 'Valid player name (2–80 characters) is required.' });
      return;
    }

    const normalizedPhone = normalizeIndianPhone(String(playerPhone));
    if (!normalizedPhone) {
      res.status(400).json({ success: false, error: 'Valid 10-digit Indian mobile number is required.' });
      return;
    }

    const playersCount = Number(rawPlayersCount);
    if (!Number.isInteger(playersCount) || playersCount < 1 || playersCount > 40) {
      res.status(400).json({ success: false, error: 'Players count must be between 1 and 40.' });
      return;
    }

    const allowedMethods: PaymentMethod[] = ['pay_at_venue', 'upi', 'razorpay'];
    const paymentMethod: PaymentMethod = allowedMethods.includes(rawPaymentMethod)
      ? rawPaymentMethod
      : 'pay_at_venue';

    const cleanSportSlug = String(sportSlug).trim().toLowerCase();
    const venueCheck = await store.getVenueById(String(venueId));
    if (!venueCheck) {
      res.status(404).json({ success: false, error: 'Venue does not exist.' });
      return;
    }

    if (
      Array.isArray(venueCheck.sports) &&
      venueCheck.sports.length > 0 &&
      !venueCheck.sports.includes(cleanSportSlug)
    ) {
      res.status(400).json({
        success: false,
        error: `Selected sport "${cleanSportSlug}" is not offered at ${venueCheck.name}.`,
      });
      return;
    }

    let issuedGuestAccessToken: string | undefined;
    let guestTokenHash: string | undefined;
    if (!req.userId) {
      issuedGuestAccessToken = crypto.randomBytes(32).toString('hex');
      guestTokenHash = crypto.createHash('sha256').update(issuedGuestAccessToken).digest('hex');
    }

    const cleanResourceId = rawResourceId ? String(rawResourceId).trim() : undefined;

    const atomicResult = await store.createBookingAtomic(
      venueCheck.id,
      (venue, resource) => {
        const endHour = startHour + hours;
        const checkDate = new Date(`${date}T12:00:00Z`);
        const dayOfWeek = checkDate.getUTCDay();
        const isWeekend = dayOfWeek === 0 || dayOfWeek === 6;
        const baseHourlyRate = resource.pricePerHour || venue.pricePerHour;
        const weekendHourlyRate = resource.weekendPricePerHour ?? venue.weekendPricePerHour;
        const hourlyRate = isWeekend && weekendHourlyRate ? weekendHourlyRate : baseHourlyRate;
        const baseAmount = roundCurrency(hourlyRate * hours);
        const commissionRate = venue.commissionRate || 0.05;
        const platformCommission = Math.round(baseAmount * commissionRate);
        const totalAmount = roundCurrency(baseAmount + platformCommission);
        const turfEarnings = baseAmount;
        const venueOwnerUpiId = venue.ownerUpiId || '';

        const bookingRef = `BMG-${crypto.randomInt(100000, 999999)}`;
        const isOnlineHold = paymentMethod === 'upi' || paymentMethod === 'razorpay';
        const holdExpiresAt = isOnlineHold
          ? new Date(Date.now() + HOLD_MINUTES * 60 * 1000).toISOString()
          : undefined;

        const candidate: Booking = {
          id: `bkg_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
          bookingRef,
          userId: req.userId || `guest_${crypto.randomUUID()}`,
          userEmail: req.userEmail || 'guest@bookmygame.local',
          venueId: venue.id,
          venueName: venue.name,
          venueArea: venue.area,
          resourceId: resource.id,
          resourceName: resource.name,
          sportSlug: cleanSportSlug,
          sportName: cleanSportSlug.charAt(0).toUpperCase() + cleanSportSlug.slice(1),
          date,
          startHour,
          endHour,
          hours,
          playerName: cleanName,
          playerPhone: normalizedPhone,
          playersCount,
          baseAmount,
          platformCommission,
          amount: totalAmount,
          turfEarnings,
          status: isOnlineHold ? 'pending_payment' : 'confirmed',
          paymentStatus: 'unpaid',
          paymentMethod,
          holdExpiresAt,
          guestAccessTokenHash: guestTokenHash,
          razorpayOrderAmountPaise: Math.round(totalAmount * 100),
          razorpayCurrency: 'INR',
          refundStatus: 'none',
          venueOwnerUpiId,
          commissionSettled: false,
          notes: notes ? String(notes).slice(0, 300) : undefined,
          createdAt: new Date().toISOString(),
        };

        const waAlert = generateOwnerWhatsAppAlert(candidate, venue);
        candidate.ownerWhatsAppAlertUrl = waAlert.url;
        return candidate;
      },
      cleanResourceId,
      cleanSportSlug
    );

    if (!atomicResult.ok) {
      res.status(atomicResult.status).json({
        success: false,
        error: atomicResult.error,
      });
      return;
    }

    const safeBooking = sanitizeBookingForResponse(atomicResult.booking);
    res.status(201).json({
      success: true,
      message:
        atomicResult.booking.status === 'pending_payment'
          ? `Slot held for ${HOLD_MINUTES} minutes. Complete payment to confirm your pass.`
          : 'Booking confirmed successfully!',
      data: issuedGuestAccessToken ? { ...safeBooking, guestAccessToken: issuedGuestAccessToken } : safeBooking,
    });
  } catch (err) {
    next(err);
  }
};

export const getMyBookings = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.userId) {
      res.status(401).json({ success: false, error: 'Authentication required to view bookings.' });
      return;
    }
    const bookings = await store.getUserBookings(req.userId);
    res.json({ success: true, count: bookings.length, data: bookings });
  } catch (err) {
    next(err);
  }
};

export const cancelBooking = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.userId) {
      res.status(401).json({ success: false, error: 'Authentication required.' });
      return;
    }

    const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const booking = await store.getBookingById(id);

    if (!booking) {
      res.status(404).json({ success: false, error: 'Booking not found' });
      return;
    }

    const venue = await store.getVenueById(booking.venueId);
    const isPlayerOwner = booking.userId === req.userId;
    const isFacilityOwner = Boolean(venue && venue.ownerId === req.userId);
    const isAdmin = Boolean(req.userIsAdmin || req.userRole === 'admin');

    if (!isPlayerOwner && !isFacilityOwner && !isAdmin) {
      res.status(403).json({ success: false, error: 'Unauthorized to cancel this booking.' });
      return;
    }

    if (booking.status === 'cancelled' || booking.status === 'expired') {
      res.status(400).json({ success: false, error: 'This booking is already cancelled or expired.' });
      return;
    }

    if (booking.status === 'completed' && !isAdmin) {
      res.status(400).json({ success: false, error: 'Completed bookings cannot be cancelled.' });
      return;
    }

    const slotEpochMs = istSlotToEpochMs(booking.date, booking.startHour);
    const diffHours = (slotEpochMs - Date.now()) / (1000 * 60 * 60);

    if (diffHours < 2 && !isFacilityOwner && !isAdmin) {
      res.status(400).json({
        success: false,
        error: 'Free cancellation is only allowed up to 2 hours before the booked slot time. Please contact the venue operator directly.',
      });
      return;
    }

    if (booking.paymentStatus === 'paid') {
      const refundResult = await executeCustomerRefund(booking, req.userId, undefined, 'cancelled', undefined, true);
      if (!refundResult.ok) {
        res.status(refundResult.status).json({
          success: false,
          error: refundResult.error || 'Refund failed during cancellation.',
          data: refundResult.booking,
        });
        return;
      }
      res.status(refundResult.status).json({
        success: true,
        message: refundResult.message || 'Booking cancelled and refund initiated.',
        data: refundResult.booking,
      });
      return;
    }

    const updated = await store.updateBookingStatus(id, 'cancelled', undefined, req.userId);
    res.json({
      success: true,
      message: 'Booking cancelled successfully.',
      data: updated,
    });
  } catch (err) {
    next(err);
  }
};
