import { Response } from 'express';
import { store } from '../db/store';
import { monitor } from '../utils/monitoring';
import { AuthenticatedRequest, isAdminEmail } from '../middleware/auth';
import { roundCurrency } from '../utils/validation';

function logAdminAction(
  req: AuthenticatedRequest,
  action: string,
  targetType: 'venue' | 'booking' | 'user' | 'sport' | 'settlement' | 'backup',
  targetId: string,
  details: string
): void {
  store.recordAdminAudit({
    adminId: req.userId || 'unknown',
    adminEmail: req.userEmail || 'unknown',
    action,
    targetType,
    targetId,
    details,
    ipAddress: req.ip,
  });
}

/** Platform overview metrics & suspicious activity alerts for Admin Panel */
export const getAdminOverview = (_req: AuthenticatedRequest, res: Response): void => {
  const users = store.getAllUsers();
  const venues = store.getAllVenuesForAdmin();
  const bookings = store.getAllBookingsForAdmin();
  const loginLogs = store.getAllLoginLogsForAdmin(25);
  const sports = store.getAllSportsForAdmin();

  const eligibleBookings = bookings.filter(
    (b) => !b.isOwnerBlocked && b.status !== 'cancelled' && b.status !== 'expired'
  );
  const paidEligible = eligibleBookings.filter((b) => b.paymentStatus === 'paid');

  const totalBookingVolume = roundCurrency(
    paidEligible.reduce((sum, b) => sum + (b.amount || 0), 0)
  );
  const totalCommissionEarned = roundCurrency(
    paidEligible.reduce((sum, b) => sum + (b.platformCommission || 0), 0)
  );
  const totalUnpaidCommission = roundCurrency(
    venues.reduce((sum, v) => sum + (v.unpaidCommission || 0), 0)
  );
  const pendingUpiVerifications = bookings.filter((b) => b.paymentStatus === 'pending_verification').length;
  const blockedVenues = venues.filter((v) => v.isCommissionBlocked).length;
  const pendingVenues = venues.filter(
    (v) => v.verificationStatus === 'pending' || v.verificationStatus === 'under_review' || !v.verificationStatus
  ).length;

  const metrics = monitor.getMetrics(store.getCounts());

  res.json({
    success: true,
    data: {
      users: {
        total: users.length,
        players: users.filter((u) => u.role === 'player').length,
        owners: users.filter((u) => u.role === 'owner').length,
        admins: users.filter((u) => u.role === 'admin' || isAdminEmail(u.email)).length,
      },
      venues: {
        total: venues.length,
        verified: venues.filter((v) => v.verificationStatus === 'verified' || v.isVerified).length,
        pending: pendingVenues,
        rejected: venues.filter((v) => v.verificationStatus === 'rejected').length,
        active: venues.filter((v) => v.isActive).length,
        commissionBlocked: blockedVenues,
      },
      bookings: {
        total: bookings.length,
        confirmed: bookings.filter((b) => b.status === 'confirmed').length,
        completed: bookings.filter((b) => b.status === 'completed').length,
        cancelled: bookings.filter((b) => b.status === 'cancelled').length,
        pendingUpiVerifications,
      },
      financials: {
        totalBookingVolume,
        totalCommissionEarned,
        totalUnpaidCommission,
      },
      alerts: {
        pendingVenues,
        pendingUpiVerifications,
        blockedVenues,
      },
      sportsCount: sports.length,
      recentLoginsCount: loginLogs.length,
      system: metrics,
    },
  });
};

export const listAdminVenues = (_req: AuthenticatedRequest, res: Response): void => {
  const venues = store.getAllVenuesForAdmin();
  res.json({ success: true, count: venues.length, data: venues });
};

export const verifyAdminVenue = (req: AuthenticatedRequest, res: Response): void => {
  const venueId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const { status } = req.body;

  if (!status || !['verified', 'under_review', 'rejected'].includes(status)) {
    res.status(400).json({
      success: false,
      error: 'Valid status (verified, under_review, rejected) is required.',
    });
    return;
  }

  const updated = store.setVenueVerification(venueId, status);
  if (!updated) {
    res.status(404).json({ success: false, error: 'Venue not found.' });
    return;
  }

  logAdminAction(req, `VENUE_${status.toUpperCase()}`, 'venue', venueId, `Venue "${updated.name}" set to ${status}`);
  res.json({
    success: true,
    message: `Venue "${updated.name}" status updated to ${status}.`,
    data: updated,
  });
};

export const toggleAdminVenueActive = (req: AuthenticatedRequest, res: Response): void => {
  const venueId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const updated = store.toggleVenueActiveByAdmin(venueId);
  if (!updated) {
    res.status(404).json({ success: false, error: 'Venue not found.' });
    return;
  }
  logAdminAction(req, 'VENUE_TOGGLE_ACTIVE', 'venue', venueId, `${updated.name} active=${updated.isActive}`);
  res.json({
    success: true,
    message: `Venue "${updated.name}" is now ${updated.isActive ? 'Live' : 'Paused'}.`,
    data: updated,
  });
};

export const toggleAdminVenueFeatured = (req: AuthenticatedRequest, res: Response): void => {
  const venueId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const updated = store.toggleVenueFeaturedByAdmin(venueId);
  if (!updated) {
    res.status(404).json({ success: false, error: 'Venue not found.' });
    return;
  }
  logAdminAction(req, 'VENUE_TOGGLE_FEATURED', 'venue', venueId, `${updated.name} featured=${updated.isFeatured}`);
  res.json({
    success: true,
    message: `Venue "${updated.name}" featured status set to ${updated.isFeatured}.`,
    data: updated,
  });
};

export const settleAdminVenueCommission = (req: AuthenticatedRequest, res: Response): void => {
  const venueId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const { amount, ref } = req.body || {};
  const result = store.settleCommission(
    venueId,
    Number(amount) || 0,
    String(ref || `ADM_${Date.now()}`).trim(),
    req.userId || 'admin'
  );
  if (!result.ok) {
    res.status(result.status).json({ success: false, error: result.error });
    return;
  }
  logAdminAction(
    req,
    'SETTLE_COMMISSION',
    'settlement',
    result.settlement.id,
    `Settled ₹${result.settlement.amount} for ${result.venue.name} (Ref: ${result.settlement.reference})`
  );
  res.json({
    success: true,
    message: result.message,
    data: result.venue,
    settlement: result.settlement,
  });
};

export const deleteAdminVenue = (req: AuthenticatedRequest, res: Response): void => {
  const venueId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const target = store.getVenueById(venueId);
  const deleted = store.deleteVenueByAdmin(venueId);
  if (!deleted) {
    res.status(404).json({ success: false, error: 'Venue not found.' });
    return;
  }
  logAdminAction(req, 'VENUE_DELETE', 'venue', venueId, `Deleted venue ${target?.name || venueId}`);
  res.json({ success: true, message: 'Venue removed from platform.' });
};

export const listAdminBookings = (_req: AuthenticatedRequest, res: Response): void => {
  const bookings = store.getAllBookingsForAdmin();
  res.json({ success: true, count: bookings.length, data: bookings });
};

export const updateAdminBookingStatus = (req: AuthenticatedRequest, res: Response): void => {
  const bookingId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const { status, paymentStatus } = req.body || {};

  if (!status || !['confirmed', 'completed', 'cancelled'].includes(status)) {
    res.status(400).json({ success: false, error: 'Valid booking status is required.' });
    return;
  }

  const updated = store.updateBookingStatus(bookingId, status, paymentStatus, req.userId);
  if (!updated) {
    res.status(404).json({ success: false, error: 'Booking not found.' });
    return;
  }

  logAdminAction(req, 'BOOKING_STATUS', 'booking', bookingId, `${updated.bookingRef} -> ${status}`);
  res.json({
    success: true,
    message: `Booking ${updated.bookingRef} marked as ${status}.`,
    data: updated,
  });
};

export const confirmAdminBookingPayment = (req: AuthenticatedRequest, res: Response): void => {
  const bookingId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const { approved = true } = req.body || {};
  const booking = store.getBookingById(bookingId);
  if (!booking) {
    res.status(404).json({ success: false, error: 'Booking not found.' });
    return;
  }

  if (approved && booking.paymentStatus === 'paid') {
    res.status(409).json({ success: false, error: 'Booking is already marked paid.' });
    return;
  }

  const updated = approved
    ? store.updateBookingStatus(
        bookingId,
        booking.status === 'pending_payment' ? 'confirmed' : booking.status,
        'paid',
        req.userId
      )
    : store.updateBookingStatus(bookingId, 'cancelled', 'failed', req.userId);

  logAdminAction(
    req,
    approved ? 'PAYMENT_CONFIRMED' : 'PAYMENT_REJECTED',
    'booking',
    bookingId,
    `${booking.bookingRef} (UTR: ${booking.utrReference || 'N/A'})`
  );

  res.json({
    success: true,
    message: approved
      ? `Payment verified for ${booking.bookingRef}.`
      : `Payment rejected and booking ${booking.bookingRef} cancelled.`,
    data: updated,
  });
};

export const listAdminUsers = (_req: AuthenticatedRequest, res: Response): void => {
  const users = store.getAllUsers().map((u) => ({
    id: u.id,
    name: u.name,
    email: u.email,
    phone: u.phone || '',
    avatarUrl: u.avatarUrl,
    role: u.role,
    isAdmin: u.role === 'admin' || isAdminEmail(u.email),
    authProvider: u.authProvider || 'google',
    emailVerified: Boolean(u.emailVerified),
    lastLoginAt: u.lastLoginAt,
    loginCount: u.loginCount || 0,
    createdAt: u.createdAt,
  }));

  res.json({ success: true, count: users.length, data: users });
};

export const updateAdminUserRole = (req: AuthenticatedRequest, res: Response): void => {
  const targetUserId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const { role } = req.body || {};

  if (!role || !['player', 'owner', 'admin'].includes(role)) {
    res.status(400).json({ success: false, error: 'Valid role (player, owner, admin) is required.' });
    return;
  }

  const updated = store.updateUserRole(targetUserId, role);
  if (!updated) {
    res.status(404).json({ success: false, error: 'User not found.' });
    return;
  }

  logAdminAction(req, 'USER_ROLE_CHANGE', 'user', targetUserId, `${updated.email} -> ${role}`);
  res.json({
    success: true,
    message: `Updated ${updated.name}'s role to ${role}.`,
    data: {
      id: updated.id,
      name: updated.name,
      email: updated.email,
      role: updated.role,
      isAdmin: updated.role === 'admin' || isAdminEmail(updated.email),
    },
  });
};

export const listAdminLoginLogs = (_req: AuthenticatedRequest, res: Response): void => {
  const logs = store.getAllLoginLogsForAdmin(100);
  res.json({ success: true, count: logs.length, data: logs });
};

export const listAdminAuditLogs = (_req: AuthenticatedRequest, res: Response): void => {
  const logs = store.getAdminAuditLogs(100);
  res.json({ success: true, count: logs.length, data: logs });
};

export const getAdminCommissionsReport = (_req: AuthenticatedRequest, res: Response): void => {
  const venues = store.getAllVenuesForAdmin();
  const ledger = store.getCommissionLedger();
  const settlements = store.getSettlements();
  const bookings = store.getAllBookingsForAdmin();

  const weekendBookings = bookings.filter((b) => {
    const day = new Date(`${b.date}T12:00:00Z`).getUTCDay();
    return (day === 0 || day === 6) && b.status !== 'cancelled' && b.paymentStatus === 'paid';
  });

  const ownerMap = new Map<
    string,
    { ownerId: string; ownerName: string; venuesCount: number; unpaidCommission: number; totalCommissionEarned: number }
  >();
  for (const v of venues) {
    const existing = ownerMap.get(v.ownerId) || {
      ownerId: v.ownerId,
      ownerName: v.ownerFullName || v.ownerId,
      venuesCount: 0,
      unpaidCommission: 0,
      totalCommissionEarned: 0,
    };
    existing.venuesCount += 1;
    existing.unpaidCommission = roundCurrency(existing.unpaidCommission + (v.unpaidCommission || 0));
    ownerMap.set(v.ownerId, existing);
  }
  for (const entry of ledger) {
    if (entry.type === 'accrual' && entry.status === 'accrued') {
      const rec = ownerMap.get(entry.ownerId);
      if (rec) {
        rec.totalCommissionEarned = roundCurrency(rec.totalCommissionEarned + entry.commissionAmount);
      }
    }
  }

  res.json({
    success: true,
    data: {
      ledger,
      settlements,
      ownerSummary: Array.from(ownerMap.values()),
      weekendReport: {
        bookingsCount: weekendBookings.length,
        grossVolume: roundCurrency(weekendBookings.reduce((s, b) => s + (b.amount || 0), 0)),
        turfEarnings: roundCurrency(weekendBookings.reduce((s, b) => s + (b.turfEarnings || b.baseAmount || 0), 0)),
        platformCommission: roundCurrency(weekendBookings.reduce((s, b) => s + (b.platformCommission || 0), 0)),
      },
    },
  });
};

export const listAdminSports = (_req: AuthenticatedRequest, res: Response): void => {
  const sports = store.getAllSportsForAdmin();
  res.json({ success: true, data: sports });
};

export const toggleAdminSport = (req: AuthenticatedRequest, res: Response): void => {
  const sportId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const updated = store.toggleSportActive(sportId);
  if (!updated) {
    res.status(404).json({ success: false, error: 'Sport not found.' });
    return;
  }
  logAdminAction(req, 'SPORT_TOGGLE', 'sport', sportId, `${updated.name} isActive=${updated.isActive}`);
  res.json({
    success: true,
    message: `${updated.name} is now ${updated.isActive ? 'Visible' : 'Hidden'}.`,
    data: updated,
  });
};
