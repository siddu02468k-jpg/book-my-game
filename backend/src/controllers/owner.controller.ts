import { Response, NextFunction } from 'express';
import crypto from 'crypto';
import { store } from '../db/store';
import { AuthenticatedRequest } from '../middleware/auth';
import { Venue, VenueResource, MaintenanceWindow } from '../types';
import { monitor } from '../utils/monitoring';
import { executeCustomerRefund } from './payments.controller';
import { isSafeMediaUrl, isValidDateString, normalizeIndianPhone } from '../utils/validation';

function validateResourceSportForVenue(
  venueSports: string[],
  rawSportSlug: unknown,
  fallbackDefault?: string
): { ok: true; sportSlug?: string } | { ok: false; error: string } {
  const offered = (Array.isArray(venueSports) ? venueSports : [])
    .map((s) => String(s || '').trim().toLowerCase())
    .filter(Boolean);

  if (rawSportSlug === undefined) {
    return { ok: true, sportSlug: fallbackDefault };
  }
  if (rawSportSlug === null || typeof rawSportSlug !== 'string' || !rawSportSlug.trim()) {
    return {
      ok: false,
      error: `Valid sportSlug offered by the venue is required${offered.length ? ` (${offered.join(', ')})` : ''}.`,
    };
  }
  const clean = rawSportSlug.trim().toLowerCase();
  if (offered.length > 0 && !offered.includes(clean)) {
    return {
      ok: false,
      error: `Sport "${clean}" is not offered by this venue. Allowed sports: ${offered.join(', ')}.`,
    };
  }
  return { ok: true, sportSlug: clean };
}

function parseOptionalHourlyPrice(
  raw: unknown,
  label: string
): { ok: true; value?: number } | { ok: false; error: string } {
  if (raw === undefined || raw === null || raw === '') {
    return { ok: true, value: undefined };
  }
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0 || num > 50000) {
    return { ok: false, error: `Valid ${label} (₹1–₹50,000) is required.` };
  }
  return { ok: true, value: num };
}

export const getOwnerVenues = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.userId) {
      res.status(401).json({ success: false, error: 'Authentication required.' });
      return;
    }
    const venues = req.userIsAdmin ? await store.getAllVenuesForAdmin() : await store.getOwnerVenues(req.userId);
    res.json({ success: true, count: venues.length, data: venues });
  } catch (err) {
    next(err);
  }
};

export const addOwnerVenue = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.userId) {
      res.status(401).json({ success: false, error: 'Authentication required.' });
      return;
    }

    const {
      name,
      area,
      address,
      description,
      pricePerHour,
      weekendPricePerHour,
      withLightsPricePerHour,
      weekendWithLightsPricePerHour,
      openHour = 6,
      closeHour = 23,
      isIndoor = false,
      amenities = [],
      sports = ['cricket'],
      images = [],
      ownerFullName,
      ownerPhone,
      ownerAltPhone,
      governmentIdType = 'Electricity Bill of Turf Facility',
      governmentIdNumber,
      ownershipDocProof,
      googleMapsUrl,
      pitchType = 'Artificial AstroTurf',
      ownerUpiId,
      bankAccountNumber,
      bankIfsc,
      resources: rawResources,
    } = req.body;

    if (!name || !String(name).trim()) {
      res.status(400).json({ success: false, error: 'Turf / Facility Name is required.' });
      return;
    }
    if (!area || !String(area).trim()) {
      res.status(400).json({ success: false, error: 'Area in Kurnool is required.' });
      return;
    }

    const price = Number(pricePerHour);
    if (!Number.isFinite(price) || price <= 0 || price > 50000) {
      res.status(400).json({ success: false, error: 'Valid hourly price (₹1–₹50,000) is required.' });
      return;
    }

    const wkPrice =
      weekendPricePerHour !== undefined && weekendPricePerHour !== ''
        ? Number(weekendPricePerHour)
        : price + 100;
    if (!Number.isFinite(wkPrice) || wkPrice <= 0 || wkPrice > 50000) {
      res.status(400).json({ success: false, error: 'Valid weekend hourly price is required.' });
      return;
    }

    const lightsCheck = parseOptionalHourlyPrice(withLightsPricePerHour, 'weekday with-lights price');
    if (!lightsCheck.ok) {
      res.status(400).json({ success: false, error: lightsCheck.error });
      return;
    }
    const wkLightsCheck = parseOptionalHourlyPrice(weekendWithLightsPricePerHour, 'weekend with-lights price');
    if (!wkLightsCheck.ok) {
      res.status(400).json({ success: false, error: wkLightsCheck.error });
      return;
    }

    const openH = Number(openHour);
    const closeH = Number(closeHour);
    if (!Number.isInteger(openH) || !Number.isInteger(closeH) || openH < 0 || closeH > 24 || closeH <= openH) {
      res.status(400).json({ success: false, error: 'Valid operating hours (openHour < closeHour, 0-24) required.' });
      return;
    }

    if (!ownerFullName || !String(ownerFullName).trim()) {
      res.status(400).json({ success: false, error: 'Real Owner Legal Full Name is required for verification.' });
      return;
    }

    const cleanPhone = normalizeIndianPhone(String(ownerPhone || ''));
    if (!cleanPhone) {
      res.status(400).json({ success: false, error: 'Valid 10-digit owner mobile number is required.' });
      return;
    }

    if (!governmentIdNumber || !String(governmentIdNumber).trim()) {
      res.status(400).json({
        success: false,
        error: `Ownership proof document number (${governmentIdType}) is required.`,
      });
      return;
    }

    if (!Array.isArray(images) || images.length === 0) {
      res.status(400).json({
        success: false,
        error: 'At least one real photo of your turf ground or court is required.',
      });
      return;
    }

    const safeImages = images.filter(isSafeMediaUrl).slice(0, 10);
    if (safeImages.length === 0) {
      res.status(400).json({
        success: false,
        error: 'Invalid turf image format. Upload PNG/JPEG/WEBP images or valid HTTP/HTTPS URLs (SVG/scripts blocked).',
      });
      return;
    }

    let safeProof = '';
    if (ownershipDocProof) {
      if (!isSafeMediaUrl(ownershipDocProof)) {
        res.status(400).json({
          success: false,
          error: 'Invalid ownership proof file format. Upload PNG/JPEG/WEBP or HTTPS URL.',
        });
        return;
      }
      safeProof = ownershipDocProof;
    }

    const cleanUpi = String(ownerUpiId || '').trim();
    if (!cleanUpi || !/^[a-zA-Z0-9._-]{2,}@[a-zA-Z]{2,}$/.test(cleanUpi)) {
      res.status(400).json({
        success: false,
        error: 'Valid receiving UPI ID (e.g. yourname@okhdfcbank or 9876543210@ybl) is required.',
      });
      return;
    }

    const baseSlug = `${String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${String(area).toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
    const allVenues = await store.getAllVenuesForAdmin();
    const existingSlug = allVenues.some((v) => v.slug === baseSlug);
    const slug = existingSlug ? `${baseSlug}-${Date.now().toString().slice(-4)}` : baseSlug;

    const venueId = `ven_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`;
    const createdAt = new Date().toISOString();
    const cleanSports =
      Array.isArray(sports) && sports.length > 0 ? sports.map((s: any) => String(s).toLowerCase()) : ['cricket'];

    let parsedResources: VenueResource[] | undefined;
    if (Array.isArray(rawResources) && rawResources.length > 0) {
      parsedResources = [];
      for (let i = 0; i < rawResources.length; i++) {
        const item = rawResources[i];
        const rName = String(item?.name || '').trim();
        const rPrice = Number(item?.pricePerHour ?? price);
        const rWkPrice =
          item?.weekendPricePerHour !== undefined && item?.weekendPricePerHour !== ''
            ? Number(item.weekendPricePerHour)
            : wkPrice;
        if (rName.length < 2 || rName.length > 80) {
          res.status(400).json({ success: false, error: 'Each resource must have a name (2–80 characters).' });
          return;
        }
        if (!Number.isFinite(rPrice) || rPrice <= 0 || rPrice > 50000) {
          res.status(400).json({ success: false, error: `Invalid hourly price for resource "${rName}".` });
          return;
        }
        const sportCheck = validateResourceSportForVenue(cleanSports, item?.sportSlug, cleanSports[0]);
        if (!sportCheck.ok) {
          res.status(400).json({ success: false, error: `Invalid sport for resource "${rName}": ${sportCheck.error}` });
          return;
        }
        parsedResources.push({
          id: `res_${Date.now()}_${i}_${crypto.randomBytes(2).toString('hex')}`,
          venueId,
          name: rName,
          sportSlug: sportCheck.sportSlug,
          pricePerHour: rPrice,
          weekendPricePerHour: Number.isFinite(rWkPrice) && rWkPrice > 0 ? rWkPrice : undefined,
          withLightsPricePerHour:
            item?.withLightsPricePerHour !== undefined && item?.withLightsPricePerHour !== ''
              ? Number(item.withLightsPricePerHour)
              : lightsCheck.value,
          weekendWithLightsPricePerHour:
            item?.weekendWithLightsPricePerHour !== undefined && item?.weekendWithLightsPricePerHour !== ''
              ? Number(item.weekendWithLightsPricePerHour)
              : wkLightsCheck.value,
          isActive: true,
          status: 'active',
          maintenanceWindows: [],
          isDefault: i === 0,
          createdAt,
        });
      }
    }

    const newVenue: Venue = {
      id: venueId,
      ownerId: req.userId,
      name: String(name).trim(),
      slug,
      city: 'Kurnool',
      area: String(area).trim(),
      address: address?.trim() || `${String(area).trim()}, Kurnool`,
      description:
        description?.trim() || `Sports turf and hourly slot facility in ${String(area).trim()}, Kurnool.`,
      pricePerHour: price,
      weekendPricePerHour: wkPrice,
      withLightsPricePerHour: lightsCheck.value,
      weekendWithLightsPricePerHour: wkLightsCheck.value,
      openHour: openH,
      closeHour: closeH,
      isIndoor: Boolean(isIndoor),
      isFeatured: false,
      isActive: false,
      amenities:
        Array.isArray(amenities) && amenities.length > 0
          ? amenities
          : ['Parking', 'Drinking Water', 'Floodlights'],
      images: safeImages,
      sports: cleanSports,
      rating: 5.0,
      reviewCount: 0,
      cancellationPolicy: 'Free cancellation up to 2 hours before the booked slot time.',
      ownerFullName: String(ownerFullName).trim(),
      ownerPhone: cleanPhone,
      ownerAltPhone: ownerAltPhone ? String(ownerAltPhone).trim() : '',
      governmentIdType: String(governmentIdType),
      governmentIdNumber: String(governmentIdNumber).trim(),
      ownershipDocProof: safeProof,
      isVerified: false,
      verificationStatus: 'pending',
      googleMapsUrl: googleMapsUrl?.trim() || '',
      pitchType: pitchType?.trim() || 'AstroTurf',
      ownerUpiId: cleanUpi,
      bankAccountNumber: bankAccountNumber?.trim() || '',
      bankIfsc: bankIfsc?.trim() || '',
      commissionRate: 0.05,
      unpaidCommission: 0,
      commissionThreshold: 300,
      isCommissionBlocked: false,
      resources: parsedResources,
      createdAt,
    };

    const created = await store.createVenue(newVenue);
    res.status(201).json({
      success: true,
      message: `Turf "${created.name}" submitted for Administrator verification! Once approved in the Admin Panel, it will go live for Kurnool players.`,
      data: created,
    });
  } catch (err) {
    next(err);
  }
};

export const updateOwnerVenue = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.userId) {
      res.status(401).json({ success: false, error: 'Authentication required.' });
      return;
    }

    const venueId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const existing = await store.getVenueById(venueId);
    if (!existing || (existing.ownerId !== req.userId && !req.userIsAdmin)) {
      res.status(403).json({ success: false, error: 'Unauthorized or venue not found.' });
      return;
    }

    const {
      name,
      area,
      address,
      description,
      pricePerHour,
      weekendPricePerHour,
      withLightsPricePerHour,
      weekendWithLightsPricePerHour,
      openHour,
      closeHour,
      isIndoor,
      amenities,
      sports,
      images,
      googleMapsUrl,
      pitchType,
      ownerUpiId,
    } = req.body;

    const updates: Partial<Venue> = {};
    if (name !== undefined && String(name).trim()) updates.name = String(name).trim();
    if (area !== undefined && String(area).trim()) updates.area = String(area).trim();
    if (address !== undefined) updates.address = String(address).trim();
    if (description !== undefined) updates.description = String(description).trim();
    if (pitchType !== undefined) updates.pitchType = String(pitchType).trim();
    if (googleMapsUrl !== undefined) updates.googleMapsUrl = String(googleMapsUrl).trim();
    if (isIndoor !== undefined) updates.isIndoor = Boolean(isIndoor);

    if (pricePerHour !== undefined) {
      const p = Number(pricePerHour);
      if (!Number.isFinite(p) || p <= 0 || p > 50000) {
        res.status(400).json({ success: false, error: 'Invalid hourly price.' });
        return;
      }
      updates.pricePerHour = p;
    }

    if (weekendPricePerHour !== undefined) {
      const wp = Number(weekendPricePerHour);
      if (!Number.isFinite(wp) || wp <= 0 || wp > 50000) {
        res.status(400).json({ success: false, error: 'Invalid weekend hourly price.' });
        return;
      }
      updates.weekendPricePerHour = wp;
    }

    if (withLightsPricePerHour !== undefined) {
      const lp = parseOptionalHourlyPrice(withLightsPricePerHour, 'weekday with-lights price');
      if (!lp.ok) {
        res.status(400).json({ success: false, error: lp.error });
        return;
      }
      updates.withLightsPricePerHour = lp.value;
    }

    if (weekendWithLightsPricePerHour !== undefined) {
      const wlp = parseOptionalHourlyPrice(weekendWithLightsPricePerHour, 'weekend with-lights price');
      if (!wlp.ok) {
        res.status(400).json({ success: false, error: wlp.error });
        return;
      }
      updates.weekendWithLightsPricePerHour = wlp.value;
    }

    const nextOpen = openHour !== undefined ? Number(openHour) : existing.openHour;
    const nextClose = closeHour !== undefined ? Number(closeHour) : existing.closeHour;
    if (!Number.isInteger(nextOpen) || !Number.isInteger(nextClose) || nextOpen < 0 || nextClose > 24 || nextClose <= nextOpen) {
      res.status(400).json({ success: false, error: 'Invalid operating hours.' });
      return;
    }
    updates.openHour = nextOpen;
    updates.closeHour = nextClose;

    if (Array.isArray(amenities)) updates.amenities = amenities.map((a: any) => String(a));
    if (Array.isArray(sports) && sports.length > 0) {
      const nextSports = sports.map((s: any) => String(s).trim().toLowerCase()).filter(Boolean);
      const existingResources = await store.getVenueResources(venueId, true);
      const conflictRes = existingResources.find(
        (r) => r.sportSlug && !nextSports.includes(r.sportSlug.toLowerCase())
      );
      if (conflictRes) {
        res.status(400).json({
          success: false,
          error: `Cannot remove sport "${conflictRes.sportSlug}" while resource "${conflictRes.name}" is assigned to it. Update or reassign the resource first.`,
        });
        return;
      }
      updates.sports = nextSports;
    }
    if (Array.isArray(images) && images.length > 0) {
      const safeImgs = images.filter(isSafeMediaUrl).slice(0, 10);
      if (safeImgs.length === 0) {
        res.status(400).json({ success: false, error: 'Invalid image list.' });
        return;
      }
      updates.images = safeImgs;
    }

    if (ownerUpiId !== undefined) {
      const cleanUpi = String(ownerUpiId).trim();
      if (!/^[a-zA-Z0-9._-]{2,}@[a-zA-Z]{2,}$/.test(cleanUpi)) {
        res.status(400).json({ success: false, error: 'Valid receiving UPI ID is required.' });
        return;
      }
      updates.ownerUpiId = cleanUpi;
    }

    const updated = await store.updateVenue(venueId, req.userId, Boolean(req.userIsAdmin), updates);
    res.json({
      success: true,
      message: 'Turf facility details updated successfully.',
      data: updated,
    });
  } catch (err) {
    next(err);
  }
};

export const deleteOwnerVenue = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.userId) {
      res.status(401).json({ success: false, error: 'Authentication required.' });
      return;
    }

    const venueId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    if (req.userIsAdmin) {
      const ok = await store.deleteVenueByAdmin(venueId);
      if (!ok) {
        res.status(404).json({ success: false, error: 'Venue not found.' });
        return;
      }
      res.json({ success: true, message: 'Venue deleted cleanly.' });
      return;
    }

    const result = await store.deleteVenueByOwner(venueId, req.userId);
    if (!result.ok) {
      res.status(400).json({ success: false, error: result.error });
      return;
    }
    res.json({ success: true, message: 'Venue deleted cleanly.' });
  } catch (err) {
    next(err);
  }
};

export const toggleVenueActive = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.userId) {
      res.status(401).json({ success: false, error: 'Authentication required.' });
      return;
    }
    const venueId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const venue = await store.getVenueById(venueId);
    if (!venue || (venue.ownerId !== req.userId && !req.userIsAdmin)) {
      res.status(403).json({ success: false, error: 'Venue not found or unauthorized.' });
      return;
    }

    if (!venue.isActive && venue.verificationStatus !== 'verified' && !req.userIsAdmin) {
      res.status(403).json({
        success: false,
        error: 'This venue is awaiting Administrator verification before going live.',
      });
      return;
    }
    if (!venue.isActive && venue.isCommissionBlocked && !req.userIsAdmin) {
      res.status(403).json({
        success: false,
        error: 'Venue is paused due to unpaid platform commission. Please settle commission first.',
      });
      return;
    }

    const updated = await store.toggleVenueActive(venueId, req.userId, Boolean(req.userIsAdmin));
    if (!updated) {
      res.status(404).json({ success: false, error: 'Venue not found or unauthorized.' });
      return;
    }

    res.json({
      success: true,
      message: `Venue ${updated.isActive ? 'activated' : 'paused'} successfully`,
      data: updated,
    });
  } catch (err) {
    next(err);
  }
};

export const getOwnerBookings = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.userId) {
      res.status(401).json({ success: false, error: 'Authentication required.' });
      return;
    }
    const allBookings = req.userIsAdmin
      ? await store.getAllBookingsForAdmin()
      : await store.getOwnerBookings(req.userId);
    const filterVenueId = req.query.venueId ? String(req.query.venueId).trim() : undefined;
    const filterResourceId = req.query.resourceId ? String(req.query.resourceId).trim() : undefined;
    const bookings = allBookings.filter((b) => {
      if (filterVenueId && b.venueId !== filterVenueId) return false;
      if (filterResourceId && b.resourceId !== filterResourceId) return false;
      return true;
    });
    res.json({ success: true, count: bookings.length, data: bookings });
  } catch (err) {
    next(err);
  }
};

export const updateBookingStatus = async (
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
    const { status, paymentStatus } = req.body;

    if (!status || !['confirmed', 'completed', 'cancelled'].includes(status)) {
      res.status(400).json({ success: false, error: 'Valid status is required' });
      return;
    }

    const booking = await store.getBookingById(id);
    if (!booking) {
      res.status(404).json({ success: false, error: 'Booking not found' });
      return;
    }

    const venue = await store.getVenueById(booking.venueId);
    if (!venue || (venue.ownerId !== req.userId && !req.userIsAdmin)) {
      res.status(403).json({ success: false, error: 'Unauthorized to update bookings for this facility.' });
      return;
    }

    if (status === 'cancelled' && booking.paymentStatus === 'paid') {
      const refundResult = await executeCustomerRefund(booking, req.userId);
      if (!refundResult.ok) {
        res.status(refundResult.status).json({
          success: false,
          error: refundResult.error || 'Refund processing failed.',
          data: refundResult.booking,
        });
        return;
      }
      res.json({
        success: true,
        message: refundResult.message || 'Booking cancelled and refund/commission reversal recorded.',
        data: refundResult.booking,
      });
      return;
    }

    const updated = await store.updateBookingStatus(id, status, paymentStatus, req.userId);
    res.json({
      success: true,
      message: `Booking marked as ${status}`,
      data: updated,
    });
  } catch (err) {
    next(err);
  }
};

export const confirmOwnerUpiPayment = async (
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
      res.status(404).json({ success: false, error: 'Booking not found.' });
      return;
    }

    const venue = await store.getVenueById(booking.venueId);
    if (!venue || (venue.ownerId !== req.userId && !req.userIsAdmin)) {
      res.status(403).json({ success: false, error: 'Unauthorized to confirm payment for this booking.' });
      return;
    }

    if (booking.paymentStatus === 'paid') {
      res.status(409).json({ success: false, error: 'Payment is already marked as paid.' });
      return;
    }

    const updated = await store.updateBookingStatus(
      id,
      booking.status === 'pending_payment' ? 'confirmed' : booking.status,
      'paid',
      req.userId
    );

    res.json({
      success: true,
      message: `Payment verified and marked paid for ${booking.bookingRef}.`,
      data: updated,
    });
  } catch (err) {
    next(err);
  }
};

export const verifyPass = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.userId) {
      res.status(401).json({ success: false, error: 'Authentication required.' });
      return;
    }
    const { bookingRef } = req.body;

    if (!bookingRef) {
      res.status(400).json({ success: false, error: 'Booking reference code is required' });
      return;
    }

    const cleanRef = String(bookingRef).trim().toUpperCase();
    const found = await store.findBookingByRef(cleanRef);

    if (!found) {
      res.status(404).json({ success: false, error: `Invalid Pass! No booking found for reference ${cleanRef}` });
      return;
    }

    const venue = await store.getVenueById(found.venueId);
    if (!venue || (venue.ownerId !== req.userId && !req.userIsAdmin)) {
      res.status(403).json({
        success: false,
        error: `Unauthorized: Pass ${cleanRef} belongs to another facility.`,
      });
      return;
    }

    if (found.status === 'cancelled' || found.status === 'expired') {
      res.status(400).json({
        success: false,
        error: `Cannot check in: Pass ${cleanRef} is ${found.status}.`,
      });
      return;
    }

    const updated = await store.updateBookingStatus(found.id, 'completed', 'paid', req.userId);
    res.json({
      success: true,
      message: `Pass Verified! Player ${found.playerName} checked in successfully.`,
      data: updated,
    });
  } catch (err) {
    next(err);
  }
};

export const becomeOwner = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.userId) {
      res.status(401).json({ success: false, error: 'Authentication required.' });
      return;
    }
    const existing = await store.findUserById(req.userId);
    const nextRole = existing?.role === 'admin' ? 'admin' : 'owner';
    const updatedUser = await store.updateUserRole(req.userId, nextRole);

    res.json({
      success: true,
      message: 'Congratulations! Your account is now upgraded to Venue Owner.',
      data: updatedUser,
    });
  } catch (err) {
    next(err);
  }
};

export const updateVenueUpi = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.userId) {
      res.status(401).json({ success: false, error: 'Authentication required.' });
      return;
    }
    const venueId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const { upiId } = req.body;

    const cleanUpi = String(upiId || '').trim();
    if (!/^[a-zA-Z0-9._-]{2,}@[a-zA-Z]{2,}$/.test(cleanUpi)) {
      res.status(400).json({ success: false, error: 'Valid UPI ID (e.g. name@bank) is required' });
      return;
    }

    const updated = await store.updateVenueUpi(venueId, req.userId, cleanUpi, Boolean(req.userIsAdmin));
    if (!updated) {
      res.status(404).json({ success: false, error: 'Venue not found or unauthorized' });
      return;
    }

    res.json({
      success: true,
      message: `Turf payment UPI updated to ${updated.ownerUpiId}!`,
      data: updated,
    });
  } catch (err) {
    next(err);
  }
};

export const settleCommission = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.userId) {
      res.status(401).json({ success: false, error: 'Authentication required.' });
      return;
    }
    const venueId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const venue = await store.getVenueById(venueId);
    if (!venue || (venue.ownerId !== req.userId && !req.userIsAdmin)) {
      res.status(403).json({ success: false, error: 'Venue not found or unauthorized.' });
      return;
    }

    const { amount, ref } = req.body;
    const result = await store.settleCommission(
      venueId,
      Number(amount) || 0,
      String(ref || '').trim(),
      req.userId
    );

    if (!result.ok) {
      res.status(result.status).json({ success: false, error: result.error });
      return;
    }

    res.json({
      success: true,
      message: result.message,
      data: result.venue,
      settlement: result.settlement,
    });
  } catch (err) {
    next(err);
  }
};

export const getOwnerCommissionReport = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.userId) {
      res.status(401).json({ success: false, error: 'Authentication required.' });
      return;
    }

    const ledger = req.userIsAdmin
      ? await store.getCommissionLedger()
      : await store.getCommissionLedger({ ownerId: req.userId });
    const settlements = req.userIsAdmin
      ? await store.getSettlements()
      : await store.getSettlements({ ownerId: req.userId });
    const bookings = req.userIsAdmin
      ? await store.getAllBookingsForAdmin()
      : await store.getOwnerBookings(req.userId);

    const weekendBookings = bookings.filter((b) => {
      const day = new Date(`${b.date}T12:00:00Z`).getUTCDay();
      return (day === 0 || day === 6) && b.status !== 'cancelled' && b.paymentStatus === 'paid';
    });

    const weekendCommission = weekendBookings.reduce((sum, b) => sum + (b.platformCommission || 0), 0);
    const weekendEarnings = weekendBookings.reduce((sum, b) => sum + (b.turfEarnings || b.baseAmount || 0), 0);

    res.json({
      success: true,
      data: {
        ledger,
        settlements,
        weekendReport: {
          bookingsCount: weekendBookings.length,
          turfEarnings: weekendEarnings,
          platformCommission: weekendCommission,
        },
      },
    });
  } catch (err) {
    next(err);
  }
};

export const exportBackup = async (_req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const backup = await store.exportBackup();
    res.setHeader('Content-Type', 'application/json');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename=bookmygame-backup-${new Date().toISOString().split('T')[0]}.json`
    );
    res.json({ success: true, data: backup });
  } catch (err) {
    next(err);
  }
};

export const restoreBackup = async (req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { backupData } = req.body;
    if (!backupData) {
      res.status(400).json({ success: false, error: 'Backup data JSON payload is required' });
      return;
    }

    const success = await store.restoreBackup(backupData);
    if (!success) {
      res.status(400).json({ success: false, error: 'Invalid backup format or corrupt schema.' });
      return;
    }

    res.json({ success: true, message: 'Database backup restored successfully!' });
  } catch (err) {
    next(err);
  }
};

export const getSystemHealth = async (_req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const dbCounts = await store.getCounts();
    const metrics = monitor.getMetrics(dbCounts);
    res.json({ success: true, data: metrics });
  } catch (err) {
    next(err);
  }
};

export const blockVenueSlot = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.userId) {
      res.status(401).json({ success: false, error: 'Authentication required.' });
      return;
    }
    const venueId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const { date, startHour, hours = 1, reason = 'Walk-in Cash Booking', resourceId } = req.body;

    if (!date || !isValidDateString(date) || startHour === undefined) {
      res.status(400).json({ success: false, error: 'Valid YYYY-MM-DD date and startHour are required.' });
      return;
    }

    const blocked = await store.blockSlot(
      venueId,
      req.userId,
      date,
      Number(startHour),
      Number(hours),
      String(reason),
      Boolean(req.userIsAdmin),
      resourceId ? String(resourceId).trim() : undefined
    );
    if (!blocked) {
      res.status(409).json({
        success: false,
        error: 'Cannot block slot: Either unauthorized, invalid time, or slot is already reserved.',
      });
      return;
    }

    res.status(201).json({
      success: true,
      message: `Slot successfully blocked for ${reason}!`,
      data: blocked,
    });
  } catch (err) {
    next(err);
  }
};

export const unblockVenueSlot = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.userId) {
      res.status(401).json({ success: false, error: 'Authentication required.' });
      return;
    }
    const venueId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const { bookingId } = req.body;

    if (!bookingId) {
      res.status(400).json({ success: false, error: 'bookingId is required to unblock slot' });
      return;
    }

    const unblocked = await store.unblockSlot(venueId, req.userId, bookingId, Boolean(req.userIsAdmin));
    if (!unblocked) {
      res.status(404).json({
        success: false,
        error: 'Blocked slot record not found or not authorized.',
      });
      return;
    }

    res.json({ success: true, message: 'Slot unblocked successfully!' });
  } catch (err) {
    next(err);
  }
};

export const getBlockedVenueSlots = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.userId) {
      res.status(401).json({ success: false, error: 'Authentication required.' });
      return;
    }
    const venueId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const date = req.query.date as string | undefined;
    const resourceId = req.query.resourceId ? String(req.query.resourceId).trim() : undefined;

    const list = await store.getBlockedSlots(venueId, req.userId, date, Boolean(req.userIsAdmin), resourceId);
    res.json({ success: true, count: list.length, data: list });
  } catch (err) {
    next(err);
  }
};

export const getOwnerVenueResources = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.userId) {
      res.status(401).json({ success: false, error: 'Authentication required.' });
      return;
    }
    const venueId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const venue = await store.getVenueById(venueId);
    if (!venue) {
      res.status(404).json({ success: false, error: 'Venue not found.' });
      return;
    }
    if (venue.ownerId !== req.userId && !req.userIsAdmin) {
      res.status(403).json({ success: false, error: 'Forbidden: Only this venue owner or an admin can manage resources.' });
      return;
    }
    const resources = await store.getVenueResources(venueId, true);
    res.json({ success: true, count: resources.length, data: resources });
  } catch (err) {
    next(err);
  }
};

export const createOwnerResource = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.userId) {
      res.status(401).json({ success: false, error: 'Authentication required.' });
      return;
    }
    const venueId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const venue = await store.getVenueById(venueId);
    if (!venue) {
      res.status(404).json({ success: false, error: 'Venue not found.' });
      return;
    }
    if (venue.ownerId !== req.userId && !req.userIsAdmin) {
      res.status(403).json({ success: false, error: 'Forbidden: Only this venue owner or an admin can add resources.' });
      return;
    }

    const {
      name,
      sportSlug,
      pricePerHour,
      weekendPricePerHour,
      withLightsPricePerHour,
      weekendWithLightsPricePerHour,
      status,
    } = req.body;
    const cleanName = String(name || '').trim();
    if (cleanName.length < 2 || cleanName.length > 80) {
      res.status(400).json({ success: false, error: 'Resource name must be 2–80 characters (e.g. Net 1, Court 2).' });
      return;
    }
    const price = Number(pricePerHour ?? venue.pricePerHour);
    if (!Number.isFinite(price) || price <= 0 || price > 50000) {
      res.status(400).json({ success: false, error: 'Valid hourly price (₹1–₹50,000) is required.' });
      return;
    }
    const wkCheck = parseOptionalHourlyPrice(weekendPricePerHour, 'weekend hourly price');
    if (!wkCheck.ok) {
      res.status(400).json({ success: false, error: wkCheck.error });
      return;
    }
    const lightsCheck = parseOptionalHourlyPrice(withLightsPricePerHour, 'weekday with-lights price');
    if (!lightsCheck.ok) {
      res.status(400).json({ success: false, error: lightsCheck.error });
      return;
    }
    const wkLightsCheck = parseOptionalHourlyPrice(weekendWithLightsPricePerHour, 'weekend with-lights price');
    if (!wkLightsCheck.ok) {
      res.status(400).json({ success: false, error: wkLightsCheck.error });
      return;
    }

    const existingResources = await store.getVenueResources(venueId, true);
    if (existingResources.some((r) => r.name.toLowerCase() === cleanName.toLowerCase())) {
      res.status(409).json({ success: false, error: `A resource named "${cleanName}" already exists in this venue.` });
      return;
    }

    const sportCheck = validateResourceSportForVenue(venue.sports || [], sportSlug, venue.sports?.[0]);
    if (!sportCheck.ok) {
      res.status(400).json({ success: false, error: sportCheck.error });
      return;
    }

    const validStatus =
      status && ['active', 'disabled', 'maintenance'].includes(status)
        ? (status as VenueResource['status'])
        : 'active';

    const newResource: VenueResource = {
      id: `res_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
      venueId,
      name: cleanName,
      sportSlug: sportCheck.sportSlug,
      pricePerHour: price,
      weekendPricePerHour: wkCheck.value,
      withLightsPricePerHour: lightsCheck.value,
      weekendWithLightsPricePerHour: wkLightsCheck.value,
      isActive: validStatus === 'active',
      status: validStatus,
      maintenanceWindows: [],
      isDefault: existingResources.length === 0,
      createdAt: new Date().toISOString(),
    };

    const created = await store.createVenueResource(newResource);
    res.status(201).json({
      success: true,
      message: `Resource "${created.name}" added to ${venue.name}.`,
      data: created,
    });
  } catch (err) {
    next(err);
  }
};

export const updateOwnerResource = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.userId) {
      res.status(401).json({ success: false, error: 'Authentication required.' });
      return;
    }
    const venueId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const resourceId = Array.isArray(req.params.resourceId) ? req.params.resourceId[0] : req.params.resourceId;
    const venue = await store.getVenueById(venueId);
    if (!venue) {
      res.status(404).json({ success: false, error: 'Venue not found.' });
      return;
    }
    if (venue.ownerId !== req.userId && !req.userIsAdmin) {
      res.status(403).json({ success: false, error: 'Forbidden: Unauthorized to update this resource.' });
      return;
    }

    const {
      name,
      sportSlug,
      pricePerHour,
      weekendPricePerHour,
      withLightsPricePerHour,
      weekendWithLightsPricePerHour,
      status,
      isActive,
      maintenanceReason,
    } = req.body;
    const updates: Partial<VenueResource> = {};

    if (name !== undefined) {
      const cleanName = String(name).trim();
      if (cleanName.length < 2 || cleanName.length > 80) {
        res.status(400).json({ success: false, error: 'Resource name must be 2–80 characters.' });
        return;
      }
      updates.name = cleanName;
    }
    if (sportSlug !== undefined) {
      const sportCheck = validateResourceSportForVenue(venue.sports || [], sportSlug);
      if (!sportCheck.ok) {
        res.status(400).json({ success: false, error: sportCheck.error });
        return;
      }
      updates.sportSlug = sportCheck.sportSlug;
    }
    if (pricePerHour !== undefined) {
      const price = Number(pricePerHour);
      if (!Number.isFinite(price) || price <= 0 || price > 50000) {
        res.status(400).json({ success: false, error: 'Valid hourly price (₹1–₹50,000) is required.' });
        return;
      }
      updates.pricePerHour = price;
    }
    if (weekendPricePerHour !== undefined) {
      const wkCheck = parseOptionalHourlyPrice(weekendPricePerHour, 'weekend hourly price');
      if (!wkCheck.ok) {
        res.status(400).json({ success: false, error: wkCheck.error });
        return;
      }
      updates.weekendPricePerHour = wkCheck.value;
    }
    if (withLightsPricePerHour !== undefined) {
      const lightsCheck = parseOptionalHourlyPrice(withLightsPricePerHour, 'weekday with-lights price');
      if (!lightsCheck.ok) {
        res.status(400).json({ success: false, error: lightsCheck.error });
        return;
      }
      updates.withLightsPricePerHour = lightsCheck.value;
    }
    if (weekendWithLightsPricePerHour !== undefined) {
      const wkLightsCheck = parseOptionalHourlyPrice(weekendWithLightsPricePerHour, 'weekend with-lights price');
      if (!wkLightsCheck.ok) {
        res.status(400).json({ success: false, error: wkLightsCheck.error });
        return;
      }
      updates.weekendWithLightsPricePerHour = wkLightsCheck.value;
    }
    if (status !== undefined) {
      if (!['active', 'disabled', 'maintenance'].includes(status)) {
        res.status(400).json({ success: false, error: 'Invalid status. Must be active, disabled, or maintenance.' });
        return;
      }
      updates.status = status;
      updates.isActive = status === 'active';
    } else if (isActive !== undefined) {
      updates.isActive = Boolean(isActive);
      updates.status = updates.isActive ? 'active' : 'disabled';
    }
    if (maintenanceReason !== undefined) {
      updates.maintenanceReason = String(maintenanceReason).trim().slice(0, 200) || undefined;
    }

    const updated = await store.updateVenueResource(resourceId, venueId, updates);
    if (!updated) {
      res.status(404).json({ success: false, error: 'Resource not found for this venue.' });
      return;
    }

    res.json({
      success: true,
      message: `Resource "${updated.name}" updated.`,
      data: updated,
    });
  } catch (err) {
    next(err);
  }
};

export const toggleOwnerResource = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.userId) {
      res.status(401).json({ success: false, error: 'Authentication required.' });
      return;
    }
    const venueId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const resourceId = Array.isArray(req.params.resourceId) ? req.params.resourceId[0] : req.params.resourceId;
    const venue = await store.getVenueById(venueId);
    if (!venue) {
      res.status(404).json({ success: false, error: 'Venue not found.' });
      return;
    }
    if (venue.ownerId !== req.userId && !req.userIsAdmin) {
      res.status(403).json({ success: false, error: 'Forbidden: Unauthorized to toggle this resource.' });
      return;
    }

    const existing = await store.getResourceById(resourceId);
    if (!existing || existing.venueId !== venueId) {
      res.status(404).json({ success: false, error: 'Resource not found for this venue.' });
      return;
    }

    const nextActive = !(existing.isActive && existing.status === 'active');
    const updated = await store.updateVenueResource(resourceId, venueId, {
      isActive: nextActive,
      status: nextActive ? 'active' : 'disabled',
    });
    res.json({
      success: true,
      message: `Resource "${updated?.name}" ${nextActive ? 'enabled' : 'disabled'}.`,
      data: updated,
    });
  } catch (err) {
    next(err);
  }
};

export const setResourceMaintenance = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.userId) {
      res.status(401).json({ success: false, error: 'Authentication required.' });
      return;
    }
    const venueId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const resourceId = Array.isArray(req.params.resourceId) ? req.params.resourceId[0] : req.params.resourceId;
    const venue = await store.getVenueById(venueId);
    if (!venue) {
      res.status(404).json({ success: false, error: 'Venue not found.' });
      return;
    }
    if (venue.ownerId !== req.userId && !req.userIsAdmin) {
      res.status(403).json({ success: false, error: 'Forbidden: Unauthorized to set maintenance on this resource.' });
      return;
    }

    const existing = await store.getResourceById(resourceId);
    if (!existing || existing.venueId !== venueId) {
      res.status(404).json({ success: false, error: 'Resource not found for this venue.' });
      return;
    }

    const { enabled, reason, date, startHour, endHour, clearWindows, removeWindowId } = req.body;
    const updates: Partial<VenueResource> = {};

    if (typeof enabled === 'boolean') {
      updates.status = enabled ? 'maintenance' : 'active';
      updates.isActive = !enabled;
      updates.maintenanceReason = enabled ? String(reason || 'Scheduled Maintenance').trim().slice(0, 200) : undefined;
    }

    let nextWindows: MaintenanceWindow[] = Array.isArray(existing.maintenanceWindows)
      ? [...existing.maintenanceWindows]
      : [];

    if (clearWindows === true) {
      nextWindows = [];
    } else if (removeWindowId) {
      nextWindows = nextWindows.filter((w) => w.id !== String(removeWindowId));
    }

    if (date !== undefined || startHour !== undefined || endHour !== undefined) {
      if (!date || !isValidDateString(String(date))) {
        res.status(400).json({ success: false, error: 'Valid YYYY-MM-DD maintenance date is required.' });
        return;
      }
      const sH = Number(startHour);
      const eH = Number(endHour);
      if (!Number.isInteger(sH) || !Number.isInteger(eH) || sH < venue.openHour || eH > venue.closeHour || eH <= sH) {
        res.status(400).json({
          success: false,
          error: `Maintenance hours must be integers inside operating hours (${venue.openHour}:00 - ${venue.closeHour}:00) with endHour > startHour.`,
        });
        return;
      }
      nextWindows.push({
        id: `mnt_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
        date: String(date),
        startHour: sH,
        endHour: eH,
        reason: reason ? String(reason).trim().slice(0, 200) : 'Scheduled Maintenance',
        createdAt: new Date().toISOString(),
      });
    }

    updates.maintenanceWindows = nextWindows;
    const updated = await store.updateVenueResource(resourceId, venueId, updates);
    res.json({
      success: true,
      message: `Maintenance schedule updated for "${updated?.name}".`,
      data: updated,
    });
  } catch (err) {
    next(err);
  }
};

export const deleteOwnerResource = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.userId) {
      res.status(401).json({ success: false, error: 'Authentication required.' });
      return;
    }
    const venueId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const resourceId = Array.isArray(req.params.resourceId) ? req.params.resourceId[0] : req.params.resourceId;
    const venue = await store.getVenueById(venueId);
    if (!venue) {
      res.status(404).json({ success: false, error: 'Venue not found.' });
      return;
    }
    if (venue.ownerId !== req.userId && !req.userIsAdmin) {
      res.status(403).json({ success: false, error: 'Forbidden: Unauthorized to delete this resource.' });
      return;
    }

    const result = await store.deleteVenueResource(resourceId, venueId);
    if (!result.ok) {
      res.status(400).json({ success: false, error: result.error });
      return;
    }
    res.json({ success: true, message: 'Resource deleted cleanly.' });
  } catch (err) {
    next(err);
  }
};

export const getAdminVenues = async (_req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const venues = await store.getAllVenuesForAdmin();
    res.json({ success: true, count: venues.length, data: venues });
  } catch (err) {
    next(err);
  }
};

export const verifyVenueByAdmin = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const venueId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const { status } = req.body;

    if (!status || !['verified', 'under_review', 'rejected'].includes(status)) {
      res.status(400).json({ success: false, error: 'Valid status (verified, under_review, rejected) is required' });
      return;
    }

    const updated = await store.setVenueVerification(venueId, status);
    if (!updated) {
      res.status(404).json({ success: false, error: 'Venue not found' });
      return;
    }

    res.json({
      success: true,
      message: `Turf facility ${updated.name} verification status updated to: ${status}`,
      data: updated,
    });
  } catch (err) {
    next(err);
  }
};
