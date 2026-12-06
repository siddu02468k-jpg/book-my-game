import { Response } from 'express';
import { store } from '../db/store';
import { monitor } from '../utils/monitoring';
import { AuthenticatedRequest, isAdminEmail } from '../middleware/auth';

/** Platform overview metrics & health snapshot for Admin Panel */
export const getAdminOverview = (_req: AuthenticatedRequest, res: Response): void => {
  const users = store.getAllUsers();
  const venues = store.getAllVenuesForAdmin();
  const bookings = store.getAllBookingsForAdmin();
  const loginLogs = store.getAllLoginLogsForAdmin(25);
  const sports = store.getAllSportsForAdmin();

  const totalBookingVolume = bookings
    .filter((b) => b.status !== 'cancelled')
    .reduce((sum, b) => sum + (b.amount || 0), 0);

  const totalCommissionEarned = bookings
    .filter((b) => b.status !== 'cancelled')
    .reduce((sum, b) => sum + (b.platformCommission || 0), 0);

  const totalUnpaidCommission = venues.reduce((sum, v) => sum + (v.unpaidCommission || 0), 0);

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
        pending: venues.filter(
          (v) => v.verificationStatus === 'pending' || v.verificationStatus === 'under_review' || !v.verificationStatus
        ).length,
        rejected: venues.filter((v) => v.verificationStatus === 'rejected').length,
        active: venues.filter((v) => v.isActive).length,
      },
      bookings: {
        total: bookings.length,
        confirmed: bookings.filter((b) => b.status === 'confirmed').length,
        completed: bookings.filter((b) => b.status === 'completed').length,
        cancelled: bookings.filter((b) => b.status === 'cancelled').length,
      },
      financials: {
        totalBookingVolume,
        totalCommissionEarned,
        totalUnpaidCommission,
      },
      sportsCount: sports.length,
      recentLoginsCount: loginLogs.length,
      system: metrics,
    },
  });
};

/** List all registered venues with verification & owner details */
export const listAdminVenues = (_req: AuthenticatedRequest, res: Response): void => {
  const venues = store.getAllVenuesForAdmin();
  res.json({
    success: true,
    count: venues.length,
    data: venues,
  });
};

/** Verify, hold under review, or reject a turf venue */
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

  res.json({
    success: true,
    message: `Venue "${updated.name}" status updated to ${status}.`,
    data: updated,
  });
};

/** Toggle active/paused state of any venue */
export const toggleAdminVenueActive = (req: AuthenticatedRequest, res: Response): void => {
  const venueId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const updated = store.toggleVenueActiveByAdmin(venueId);
  if (!updated) {
    res.status(404).json({ success: false, error: 'Venue not found.' });
    return;
  }
  res.json({
    success: true,
    message: `Venue "${updated.name}" is now ${updated.isActive ? 'Live' : 'Paused'}.`,
    data: updated,
  });
};

/** Toggle featured badge on a venue */
export const toggleAdminVenueFeatured = (req: AuthenticatedRequest, res: Response): void => {
  const venueId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const updated = store.toggleVenueFeaturedByAdmin(venueId);
  if (!updated) {
    res.status(404).json({ success: false, error: 'Venue not found.' });
    return;
  }
  res.json({
    success: true,
    message: `Venue "${updated.name}" featured status set to ${updated.isFeatured}.`,
    data: updated,
  });
};

/** Settle a venue's pending platform commission */
export const settleAdminVenueCommission = (req: AuthenticatedRequest, res: Response): void => {
  const venueId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const { amount, ref } = req.body || {};
  const result = store.settleCommission(venueId, Number(amount) || 0, ref || 'ADMIN_SETTLED');
  if (!result) {
    res.status(404).json({ success: false, error: 'Venue not found.' });
    return;
  }
  res.json({
    success: true,
    message: result.message,
    data: result.venue,
  });
};

/** Remove a fraudulent or rejected venue */
export const deleteAdminVenue = (req: AuthenticatedRequest, res: Response): void => {
  const venueId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const deleted = store.deleteVenueByAdmin(venueId);
  if (!deleted) {
    res.status(404).json({ success: false, error: 'Venue not found.' });
    return;
  }
  res.json({
    success: true,
    message: 'Venue removed from platform.',
  });
};

/** List all platform bookings */
export const listAdminBookings = (_req: AuthenticatedRequest, res: Response): void => {
  const bookings = store.getAllBookingsForAdmin();
  res.json({
    success: true,
    count: bookings.length,
    data: bookings,
  });
};

/** Update booking status from Admin Panel */
export const updateAdminBookingStatus = (req: AuthenticatedRequest, res: Response): void => {
  const bookingId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const { status, paymentStatus } = req.body || {};

  if (!status || !['confirmed', 'completed', 'cancelled'].includes(status)) {
    res.status(400).json({ success: false, error: 'Valid booking status is required.' });
    return;
  }

  const updated = store.updateBookingStatus(bookingId, status, paymentStatus);
  if (!updated) {
    res.status(404).json({ success: false, error: 'Booking not found.' });
    return;
  }

  res.json({
    success: true,
    message: `Booking ${updated.bookingRef} marked as ${status}.`,
    data: updated,
  });
};

/** List all registered users (passwordHash stripped) */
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

  res.json({
    success: true,
    count: users.length,
    data: users,
  });
};

/** Update a user's role */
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

/** List recent verified sign-in logs */
export const listAdminLoginLogs = (_req: AuthenticatedRequest, res: Response): void => {
  const logs = store.getAllLoginLogsForAdmin(100);
  res.json({
    success: true,
    count: logs.length,
    data: logs,
  });
};

/** List all sports categories & toggle visibility */
export const listAdminSports = (_req: AuthenticatedRequest, res: Response): void => {
  const sports = store.getAllSportsForAdmin();
  res.json({
    success: true,
    data: sports,
  });
};

export const toggleAdminSport = (req: AuthenticatedRequest, res: Response): void => {
  const sportId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const updated = store.toggleSportActive(sportId);
  if (!updated) {
    res.status(404).json({ success: false, error: 'Sport not found.' });
    return;
  }
  res.json({
    success: true,
    message: `${updated.name} is now ${updated.isActive ? 'Visible' : 'Hidden'}.`,
    data: updated,
  });
};
