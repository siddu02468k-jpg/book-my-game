import { Response } from 'express';
import crypto from 'crypto';
import { store } from '../db/store';
import { AuthenticatedRequest } from '../middleware/auth';
import { Venue } from '../types';
import { monitor } from '../utils/monitoring';
import { isSafeMediaUrl, isValidDateString, normalizeIndianPhone } from '../utils/validation';

export const getOwnerVenues = (req: AuthenticatedRequest, res: Response): void => {
  if (!req.userId) {
    res.status(401).json({ success: false, error: 'Authentication required.' });
    return;
  }
  const venues = req.userIsAdmin ? store.getAllVenuesForAdmin() : store.getOwnerVenues(req.userId);
  res.json({ success: true, count: venues.length, data: venues });
};

export const addOwnerVenue = (req: AuthenticatedRequest, res: Response): void => {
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
    bankIfsc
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

  const wkPrice = weekendPricePerHour !== undefined && weekendPricePerHour !== ''
    ? Number(weekendPricePerHour)
    : price + 100;
  if (!Number.isFinite(wkPrice) || wkPrice <= 0 || wkPrice > 50000) {
    res.status(400).json({ success: false, error: 'Valid weekend hourly price is required.' });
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
      error: `Ownership proof document number (${governmentIdType}) is required.`
    });
    return;
  }

  if (!Array.isArray(images) || images.length === 0) {
    res.status(400).json({
      success: false,
      error: 'At least one real photo of your turf ground or court is required.'
    });
    return;
  }

  const safeImages = images.filter(isSafeMediaUrl).slice(0, 10);
  if (safeImages.length === 0) {
    res.status(400).json({
      success: false,
      error: 'Invalid turf image format. Upload PNG/JPEG/WEBP images or valid HTTP/HTTPS URLs (SVG/scripts blocked).'
    });
    return;
  }

  let safeProof = '';
  if (ownershipDocProof) {
    if (!isSafeMediaUrl(ownershipDocProof)) {
      res.status(400).json({
        success: false,
        error: 'Invalid ownership proof file format. Upload PNG/JPEG/WEBP or HTTPS URL.'
      });
      return;
    }
    safeProof = ownershipDocProof;
  }

  const cleanUpi = String(ownerUpiId || '').trim();
  if (!cleanUpi || !/^[a-zA-Z0-9._-]{2,}@[a-zA-Z]{2,}$/.test(cleanUpi)) {
    res.status(400).json({
      success: false,
      error: 'Valid receiving UPI ID (e.g. yourname@okhdfcbank or 9876543210@ybl) is required.'
    });
    return;
  }

  const baseSlug = `${String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${String(area).toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
  const existingSlug = store.getAllVenuesForAdmin().some((v) => v.slug === baseSlug);
  const slug = existingSlug ? `${baseSlug}-${Date.now().toString().slice(-4)}` : baseSlug;

  // CRITICAL RULE: New facilities MUST NOT auto-verify; Admin verification is required.
  const newVenue: Venue = {
    id: `ven_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
    ownerId: req.userId,
    name: String(name).trim(),
    slug,
    city: 'Kurnool',
    area: String(area).trim(),
    address: address?.trim() || `${String(area).trim()}, Kurnool`,
    description: description?.trim() || `Sports turf and hourly slot facility in ${String(area).trim()}, Kurnool.`,
    pricePerHour: price,
    weekendPricePerHour: wkPrice,
    openHour: openH,
    closeHour: closeH,
    isIndoor: Boolean(isIndoor),
    isFeatured: false,
    isActive: false,
    amenities: Array.isArray(amenities) && amenities.length > 0 ? amenities : ['Parking', 'Drinking Water', 'Floodlights'],
    images: safeImages,
    sports: Array.isArray(sports) && sports.length > 0 ? sports.map((s: any) => String(s).toLowerCase()) : ['cricket'],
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
    createdAt: new Date().toISOString()
  };

  const created = store.createVenue(newVenue);
  res.status(201).json({
    success: true,
    message: `Turf "${created.name}" submitted for Administrator verification! Once approved in the Admin Panel, it will go live for Kurnool players.`,
    data: created
  });
};

export const updateOwnerVenue = (req: AuthenticatedRequest, res: Response): void => {
  if (!req.userId) {
    res.status(401).json({ success: false, error: 'Authentication required.' });
    return;
  }

  const venueId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const existing = store.getVenueById(venueId);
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
    openHour,
    closeHour,
    isIndoor,
    amenities,
    sports,
    images,
    googleMapsUrl,
    pitchType,
    ownerUpiId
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

  const nextOpen = openHour !== undefined ? Number(openHour) : existing.openHour;
  const nextClose = closeHour !== undefined ? Number(closeHour) : existing.closeHour;
  if (!Number.isInteger(nextOpen) || !Number.isInteger(nextClose) || nextOpen < 0 || nextClose > 24 || nextClose <= nextOpen) {
    res.status(400).json({ success: false, error: 'Invalid operating hours.' });
    return;
  }
  updates.openHour = nextOpen;
  updates.closeHour = nextClose;

  if (Array.isArray(amenities)) updates.amenities = amenities.map((a: any) => String(a));
  if (Array.isArray(sports) && sports.length > 0) updates.sports = sports.map((s: any) => String(s).toLowerCase());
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

  const updated = store.updateVenue(venueId, req.userId, Boolean(req.userIsAdmin), updates);
  res.json({
    success: true,
    message: 'Turf facility details updated successfully.',
    data: updated
  });
};

export const deleteOwnerVenue = (req: AuthenticatedRequest, res: Response): void => {
  if (!req.userId) {
    res.status(401).json({ success: false, error: 'Authentication required.' });
    return;
  }

  const venueId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  if (req.userIsAdmin) {
    const ok = store.deleteVenueByAdmin(venueId);
    if (!ok) {
      res.status(404).json({ success: false, error: 'Venue not found.' });
      return;
    }
    res.json({ success: true, message: 'Venue deleted cleanly.' });
    return;
  }

  const result = store.deleteVenueByOwner(venueId, req.userId);
  if (!result.ok) {
    res.status(400).json({ success: false, error: result.error });
    return;
  }
  res.json({ success: true, message: 'Venue deleted cleanly.' });
};

export const toggleVenueActive = (req: AuthenticatedRequest, res: Response): void => {
  if (!req.userId) {
    res.status(401).json({ success: false, error: 'Authentication required.' });
    return;
  }
  const venueId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const venue = store.getVenueById(venueId);
  if (!venue || (venue.ownerId !== req.userId && !req.userIsAdmin)) {
    res.status(403).json({ success: false, error: 'Venue not found or unauthorized.' });
    return;
  }

  if (!venue.isActive && venue.verificationStatus !== 'verified' && !req.userIsAdmin) {
    res.status(403).json({
      success: false,
      error: 'This venue is awaiting Administrator verification before going live.'
    });
    return;
  }
  if (!venue.isActive && venue.isCommissionBlocked && !req.userIsAdmin) {
    res.status(403).json({
      success: false,
      error: 'Venue is paused due to unpaid platform commission. Please settle commission first.'
    });
    return;
  }

  const updated = store.toggleVenueActive(venueId, req.userId, Boolean(req.userIsAdmin));
  if (!updated) {
    res.status(404).json({ success: false, error: 'Venue not found or unauthorized.' });
    return;
  }

  res.json({
    success: true,
    message: `Venue ${updated.isActive ? 'activated' : 'paused'} successfully`,
    data: updated
  });
};

export const getOwnerBookings = (req: AuthenticatedRequest, res: Response): void => {
  if (!req.userId) {
    res.status(401).json({ success: false, error: 'Authentication required.' });
    return;
  }
  const bookings = req.userIsAdmin ? store.getAllBookingsForAdmin() : store.getOwnerBookings(req.userId);
  res.json({ success: true, count: bookings.length, data: bookings });
};

export const updateBookingStatus = (req: AuthenticatedRequest, res: Response): void => {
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

  const booking = store.getBookingById(id);
  if (!booking) {
    res.status(404).json({ success: false, error: 'Booking not found' });
    return;
  }

  const venue = store.getVenueById(booking.venueId);
  if (!venue || (venue.ownerId !== req.userId && !req.userIsAdmin)) {
    res.status(403).json({ success: false, error: 'Unauthorized to update bookings for this facility.' });
    return;
  }

  const updated = store.updateBookingStatus(id, status, paymentStatus, req.userId);
  res.json({
    success: true,
    message: `Booking marked as ${status}`,
    data: updated
  });
};

/** Owner confirms a player's submitted Direct UPI UTR after verifying their UPI app credit */
export const confirmOwnerUpiPayment = (req: AuthenticatedRequest, res: Response): void => {
  if (!req.userId) {
    res.status(401).json({ success: false, error: 'Authentication required.' });
    return;
  }
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const booking = store.getBookingById(id);
  if (!booking) {
    res.status(404).json({ success: false, error: 'Booking not found.' });
    return;
  }

  const venue = store.getVenueById(booking.venueId);
  if (!venue || (venue.ownerId !== req.userId && !req.userIsAdmin)) {
    res.status(403).json({ success: false, error: 'Unauthorized to confirm payment for this booking.' });
    return;
  }

  if (booking.paymentStatus === 'paid') {
    res.status(409).json({ success: false, error: 'Payment is already marked as paid.' });
    return;
  }

  const updated = store.updateBookingStatus(
    id,
    booking.status === 'pending_payment' ? 'confirmed' : booking.status,
    'paid',
    req.userId
  );

  res.json({
    success: true,
    message: `Payment verified and marked paid for ${booking.bookingRef}.`,
    data: updated
  });
};

export const verifyPass = (req: AuthenticatedRequest, res: Response): void => {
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
  const found = store.findBookingByRef(cleanRef);

  if (!found) {
    res.status(404).json({ success: false, error: `Invalid Pass! No booking found for reference ${cleanRef}` });
    return;
  }

  const venue = store.getVenueById(found.venueId);
  if (!venue || (venue.ownerId !== req.userId && !req.userIsAdmin)) {
    res.status(403).json({
      success: false,
      error: `Unauthorized: Pass ${cleanRef} belongs to another facility.`
    });
    return;
  }

  if (found.status === 'cancelled' || found.status === 'expired') {
    res.status(400).json({
      success: false,
      error: `Cannot check in: Pass ${cleanRef} is ${found.status}.`
    });
    return;
  }

  const updated = store.updateBookingStatus(found.id, 'completed', 'paid', req.userId);
  res.json({
    success: true,
    message: `Pass Verified! Player ${found.playerName} checked in successfully.`,
    data: updated
  });
};

export const becomeOwner = (req: AuthenticatedRequest, res: Response): void => {
  if (!req.userId) {
    res.status(401).json({ success: false, error: 'Authentication required.' });
    return;
  }
  const existing = store.findUserById(req.userId);
  const nextRole = existing?.role === 'admin' ? 'admin' : 'owner';
  const updatedUser = store.updateUserRole(req.userId, nextRole);

  res.json({
    success: true,
    message: 'Congratulations! Your account is now upgraded to Venue Owner.',
    data: updatedUser
  });
};

export const updateVenueUpi = (req: AuthenticatedRequest, res: Response): void => {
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

  const updated = store.updateVenueUpi(venueId, req.userId, cleanUpi, Boolean(req.userIsAdmin));
  if (!updated) {
    res.status(404).json({ success: false, error: 'Venue not found or unauthorized' });
    return;
  }

  res.json({
    success: true,
    message: `Turf payment UPI updated to ${updated.ownerUpiId}!`,
    data: updated
  });
};

export const settleCommission = (req: AuthenticatedRequest, res: Response): void => {
  if (!req.userId) {
    res.status(401).json({ success: false, error: 'Authentication required.' });
    return;
  }
  const venueId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const venue = store.getVenueById(venueId);
  if (!venue || (venue.ownerId !== req.userId && !req.userIsAdmin)) {
    res.status(403).json({ success: false, error: 'Venue not found or unauthorized.' });
    return;
  }

  const { amount, ref } = req.body;
  const result = store.settleCommission(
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
    settlement: result.settlement
  });
};

export const getOwnerCommissionReport = (req: AuthenticatedRequest, res: Response): void => {
  if (!req.userId) {
    res.status(401).json({ success: false, error: 'Authentication required.' });
    return;
  }

  const ledger = req.userIsAdmin
    ? store.getCommissionLedger()
    : store.getCommissionLedger({ ownerId: req.userId });
  const settlements = req.userIsAdmin
    ? store.getSettlements()
    : store.getSettlements({ ownerId: req.userId });
  const bookings = req.userIsAdmin
    ? store.getAllBookingsForAdmin()
    : store.getOwnerBookings(req.userId);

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
        platformCommission: weekendCommission
      }
    }
  });
};

export const exportBackup = (_req: AuthenticatedRequest, res: Response): void => {
  const backup = store.exportBackup();
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Content-Disposition', `attachment; filename=bookmygame-backup-${new Date().toISOString().split('T')[0]}.json`);
  res.json({
    success: true,
    data: backup
  });
};

export const restoreBackup = (req: AuthenticatedRequest, res: Response): void => {
  const { backupData } = req.body;
  if (!backupData) {
    res.status(400).json({ success: false, error: 'Backup data JSON payload is required' });
    return;
  }

  const success = store.restoreBackup(backupData);
  if (!success) {
    res.status(400).json({ success: false, error: 'Invalid backup format or corrupt schema.' });
    return;
  }

  res.json({
    success: true,
    message: 'Database backup restored successfully!'
  });
};

export const getSystemHealth = (_req: AuthenticatedRequest, res: Response): void => {
  const dbCounts = store.getCounts();
  const metrics = monitor.getMetrics(dbCounts);
  res.json({
    success: true,
    data: metrics
  });
};

export const blockVenueSlot = (req: AuthenticatedRequest, res: Response): void => {
  if (!req.userId) {
    res.status(401).json({ success: false, error: 'Authentication required.' });
    return;
  }
  const venueId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const { date, startHour, hours = 1, reason = 'Walk-in Cash Booking' } = req.body;

  if (!date || !isValidDateString(date) || startHour === undefined) {
    res.status(400).json({ success: false, error: 'Valid YYYY-MM-DD date and startHour are required.' });
    return;
  }

  const blocked = store.blockSlot(
    venueId,
    req.userId,
    date,
    Number(startHour),
    Number(hours),
    String(reason),
    Boolean(req.userIsAdmin)
  );
  if (!blocked) {
    res.status(409).json({
      success: false,
      error: 'Cannot block slot: Either unauthorized, invalid time, or slot is already reserved.'
    });
    return;
  }

  res.status(201).json({
    success: true,
    message: `Slot successfully blocked for ${reason}!`,
    data: blocked
  });
};

export const unblockVenueSlot = (req: AuthenticatedRequest, res: Response): void => {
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

  const unblocked = store.unblockSlot(venueId, req.userId, bookingId, Boolean(req.userIsAdmin));
  if (!unblocked) {
    res.status(404).json({
      success: false,
      error: 'Blocked slot record not found or not authorized.'
    });
    return;
  }

  res.json({
    success: true,
    message: 'Slot unblocked successfully!'
  });
};

export const getBlockedVenueSlots = (req: AuthenticatedRequest, res: Response): void => {
  if (!req.userId) {
    res.status(401).json({ success: false, error: 'Authentication required.' });
    return;
  }
  const venueId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const date = req.query.date as string | undefined;

  const list = store.getBlockedSlots(venueId, req.userId, date, Boolean(req.userIsAdmin));
  res.json({
    success: true,
    count: list.length,
    data: list
  });
};

export const getAdminVenues = (_req: AuthenticatedRequest, res: Response): void => {
  const venues = store.getAllVenuesForAdmin();
  res.json({
    success: true,
    count: venues.length,
    data: venues
  });
};

export const verifyVenueByAdmin = (req: AuthenticatedRequest, res: Response): void => {
  const venueId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const { status } = req.body;

  if (!status || !['verified', 'under_review', 'rejected'].includes(status)) {
    res.status(400).json({ success: false, error: 'Valid status (verified, under_review, rejected) is required' });
    return;
  }

  const updated = store.setVenueVerification(venueId, status);
  if (!updated) {
    res.status(404).json({ success: false, error: 'Venue not found' });
    return;
  }

  res.json({
    success: true,
    message: `Turf facility ${updated.name} verification status updated to: ${status}`,
    data: updated
  });
};
