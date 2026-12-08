import { Response, NextFunction } from 'express';
import { store } from '../db/store';
import { monitor } from '../utils/monitoring';
import { AuthenticatedRequest } from '../middleware/auth';
import { roundCurrency } from '../utils/validation';
import { executeCustomerRefund } from './payments.controller';

async function logAdminAction(
  req: AuthenticatedRequest,
  action: string,
  targetType: 'venue' | 'booking' | 'user' | 'sport' | 'settlement' | 'backup',
  targetId: string,
  details: string
): Promise<void> {
  await store.recordAdminAudit({
    adminId: req.userId || 'unknown',
    adminEmail: req.userEmail || 'unknown',
    action,
    targetType,
    targetId,
    details,
    ipAddress: req.ip,
  });
}

export const getAdminOverview = async (_req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const [users, venues, bookings, loginLogs, sports, counts] = await Promise.all([
      store.getAllUsers(),
      store.getAllVenuesForAdmin(),
      store.getAllBookingsForAdmin(),
      store.getAllLoginLogsForAdmin(25),
      store.getAllSportsForAdmin(),
      store.getCounts(),
    ]);

    const eligibleBookings = bookings.filter(
      (b) => !b.isOwnerBlocked && b.status !== 'cancelled' && b.status !== 'expired'
    );
    const paidEligible = eligibleBookings.filter((b) => b.paymentStatus === 'paid');

    const totalBookingVolume = roundCurrency(paidEligible.reduce((sum, b) => sum + (b.amount || 0), 0));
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

    const metrics = monitor.getMetrics(counts);

    res.json({
      success: true,
      data: {
        users: {
          total: users.length,
          players: users.filter((u) => u.role === 'player').length,
          owners: users.filter((u) => u.role === 'owner').length,
          admins: users.filter((u) => u.role === 'admin').length,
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
  } catch (err) {
    next(err);
  }
};

export const listAdminVenues = async (_req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const venues = await store.getAllVenuesForAdmin();
    res.json({ success: true, count: venues.length, data: venues });
  } catch (err) {
    next(err);
  }
};

export const verifyAdminVenue = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const venueId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const { status } = req.body;

    if (!status || !['verified', 'under_review', 'rejected'].includes(status)) {
      res.status(400).json({
        success: false,
        error: 'Valid status (verified, under_review, rejected) is required.',
      });
      return;
    }

    const updated = await store.setVenueVerification(venueId, status);
    if (!updated) {
      res.status(404).json({ success: false, error: 'Venue not found.' });
      return;
    }

    await logAdminAction(req, `VENUE_${status.toUpperCase()}`, 'venue', venueId, `Venue "${updated.name}" set to ${status}`);
    res.json({
      success: true,
      message: `Venue "${updated.name}" status updated to ${status}.`,
      data: updated,
    });
  } catch (err) {
    next(err);
  }
};

export const toggleAdminVenueActive = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const venueId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const updated = await store.toggleVenueActiveByAdmin(venueId);
    if (!updated) {
      res.status(404).json({ success: false, error: 'Venue not found.' });
      return;
    }
    await logAdminAction(req, 'VENUE_TOGGLE_ACTIVE', 'venue', venueId, `${updated.name} active=${updated.isActive}`);
    res.json({
      success: true,
      message: `Venue "${updated.name}" is now ${updated.isActive ? 'Live' : 'Paused'}.`,
      data: updated,
    });
  } catch (err) {
    next(err);
  }
};

export const toggleAdminVenueFeatured = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const venueId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const updated = await store.toggleVenueFeaturedByAdmin(venueId);
    if (!updated) {
      res.status(404).json({ success: false, error: 'Venue not found.' });
      return;
    }
    await logAdminAction(req, 'VENUE_TOGGLE_FEATURED', 'venue', venueId, `${updated.name} featured=${updated.isFeatured}`);
    res.json({
      success: true,
      message: `Venue "${updated.name}" featured status set to ${updated.isFeatured}.`,
      data: updated,
    });
  } catch (err) {
    next(err);
  }
};

export const settleAdminVenueCommission = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const venueId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const { amount, ref } = req.body || {};
    const result = await store.settleCommission(
      venueId,
      Number(amount) || 0,
      String(ref || `ADM_${Date.now()}`).trim(),
      req.userId || 'admin'
    );
    if (!result.ok) {
      res.status(result.status).json({ success: false, error: result.error });
      return;
    }
    await logAdminAction(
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
  } catch (err) {
    next(err);
  }
};

export const deleteAdminVenue = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const venueId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const target = await store.getVenueById(venueId);
    const deleted = await store.deleteVenueByAdmin(venueId);
    if (!deleted) {
      res.status(404).json({ success: false, error: 'Venue not found.' });
      return;
    }
    await logAdminAction(req, 'VENUE_DELETE', 'venue', venueId, `Deleted venue ${target?.name || venueId}`);
    res.json({ success: true, message: 'Venue removed from platform.' });
  } catch (err) {
    next(err);
  }
};

export const listAdminBookings = async (_req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const bookings = await store.getAllBookingsForAdmin();
    res.json({ success: true, count: bookings.length, data: bookings });
  } catch (err) {
    next(err);
  }
};

export const updateAdminBookingStatus = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const bookingId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const { status, paymentStatus } = req.body || {};

    if (!status || !['confirmed', 'completed', 'cancelled'].includes(status)) {
      res.status(400).json({ success: false, error: 'Valid booking status is required.' });
      return;
    }

    const existing = await store.getBookingById(bookingId);
    if (!existing) {
      res.status(404).json({ success: false, error: 'Booking not found.' });
      return;
    }

    if (status === 'cancelled' && existing.paymentStatus === 'paid') {
      const refundResult = await executeCustomerRefund(existing, req.userId || 'admin');
      if (!refundResult.ok) {
        res.status(refundResult.status).json({
          success: false,
          error: refundResult.error || 'Refund processing failed.',
          data: refundResult.booking,
        });
        return;
      }
      await logAdminAction(
        req,
        'BOOKING_CANCEL_REFUND',
        'booking',
        bookingId,
        `${existing.bookingRef} -> cancelled (${refundResult.booking?.refundStatus})`
      );
      res.json({
        success: true,
        message: refundResult.message || `Booking ${existing.bookingRef} cancelled and refunded.`,
        data: refundResult.booking,
      });
      return;
    }

    const updated = await store.updateBookingStatus(bookingId, status, paymentStatus, req.userId);
    if (!updated) {
      res.status(404).json({ success: false, error: 'Booking not found.' });
      return;
    }

    await logAdminAction(req, 'BOOKING_STATUS', 'booking', bookingId, `${updated.bookingRef} -> ${status}`);
    res.json({
      success: true,
      message: `Booking ${updated.bookingRef} marked as ${status}.`,
      data: updated,
    });
  } catch (err) {
    next(err);
  }
};

export const confirmAdminBookingPayment = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const bookingId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const { approved = true } = req.body || {};
    const booking = await store.getBookingById(bookingId);
    if (!booking) {
      res.status(404).json({ success: false, error: 'Booking not found.' });
      return;
    }

    if (approved && booking.paymentStatus === 'paid') {
      res.status(409).json({ success: false, error: 'Booking is already marked paid.' });
      return;
    }

    const updated = approved
      ? await store.updateBookingStatus(
          bookingId,
          booking.status === 'pending_payment' ? 'confirmed' : booking.status,
          'paid',
          req.userId
        )
      : await store.updateBookingStatus(bookingId, 'cancelled', 'failed', req.userId);

    await logAdminAction(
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
  } catch (err) {
    next(err);
  }
};

export const listAdminUsers = async (_req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const users = (await store.getAllUsers()).map((u) => ({
      id: u.id,
      name: u.name,
      email: u.email,
      phone: u.phone || '',
      avatarUrl: u.avatarUrl,
      role: u.role,
      isAdmin: u.role === 'admin',
      authProvider: u.authProvider || 'google',
      emailVerified: Boolean(u.emailVerified),
      lastLoginAt: u.lastLoginAt,
      loginCount: u.loginCount || 0,
      createdAt: u.createdAt,
    }));

    res.json({ success: true, count: users.length, data: users });
  } catch (err) {
    next(err);
  }
};

export const updateAdminUserRole = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const targetUserId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const { role } = req.body || {};

    if (!role || !['player', 'owner', 'admin'].includes(role)) {
      res.status(400).json({ success: false, error: 'Valid role (player, owner, admin) is required.' });
      return;
    }

    const allUsers = await store.getAllUsers();
    const targetUser = allUsers.find((u) => u.id === targetUserId);
    if (!targetUser) {
      res.status(404).json({ success: false, error: 'User not found.' });
      return;
    }

    if (targetUser.role === 'admin' && role !== 'admin') {
      const adminCount = allUsers.filter((u) => u.role === 'admin').length;
      if (adminCount <= 1) {
        res.status(400).json({ success: false, error: 'Cannot demote the last remaining administrator.' });
        return;
      }
    }

    const updated = await store.updateUserRole(targetUserId, role, true);
    if (!updated) {
      res.status(404).json({ success: false, error: 'User not found.' });
      return;
    }

    await logAdminAction(
      req,
      'USER_ROLE_CHANGE',
      'user',
      targetUserId,
      `${updated.email} -> ${role} (active sessions revoked)`
    );
    res.json({
      success: true,
      message: `Updated ${updated.name}'s role to ${role} and revoked active sessions.`,
      data: {
        id: updated.id,
        name: updated.name,
        email: updated.email,
        role: updated.role,
        isAdmin: updated.role === 'admin',
      },
    });
  } catch (err) {
    next(err);
  }
};

export const listAdminLoginLogs = async (
  _req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const logs = await store.getAllLoginLogsForAdmin(100);
    res.json({ success: true, count: logs.length, data: logs });
  } catch (err) {
    next(err);
  }
};

export const listAdminAuditLogs = async (
  _req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const logs = await store.getAdminAuditLogs(100);
    res.json({ success: true, count: logs.length, data: logs });
  } catch (err) {
    next(err);
  }
};

export const getAdminCommissionsReport = async (
  _req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const [venues, ledger, settlements, bookings] = await Promise.all([
      store.getAllVenuesForAdmin(),
      store.getCommissionLedger(),
      store.getSettlements(),
      store.getAllBookingsForAdmin(),
    ]);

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
  } catch (err) {
    next(err);
  }
};

export const listAdminSports = async (_req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const sports = await store.getAllSportsForAdmin();
    res.json({ success: true, data: sports });
  } catch (err) {
    next(err);
  }
};

export const toggleAdminSport = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const sportId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const updated = await store.toggleSportActive(sportId);
    if (!updated) {
      res.status(404).json({ success: false, error: 'Sport not found.' });
      return;
    }
    await logAdminAction(req, 'SPORT_TOGGLE', 'sport', sportId, `${updated.name} isActive=${updated.isActive}`);
    res.json({
      success: true,
      message: `${updated.name} is now ${updated.isActive ? 'Visible' : 'Hidden'}.`,
      data: updated,
    });
  } catch (err) {
    next(err);
  }
};

export const exportFullRecoveryBackup = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const envelope = await store.exportEncryptedRecoveryBackup();
    await logAdminAction(req, 'FULL_RECOVERY_EXPORT', 'backup', 'system', 'Exported AES-256-GCM encrypted recovery archive');
    res.setHeader('Content-Type', 'application/json');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename=bookmygame-full-recovery-${new Date().toISOString().split('T')[0]}.enc.json`
    );
    res.json({ success: true, data: envelope });
  } catch (err: any) {
    if (err?.message?.includes('BACKUP_ENCRYPTION_KEY')) {
      res.status(503).json({ success: false, error: err.message });
      return;
    }
    next(err);
  }
};

export const restoreFullRecoveryBackup = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { envelope } = req.body || {};
    if (!envelope) {
      res.status(400).json({ success: false, error: 'Encrypted recovery envelope is required.' });
      return;
    }
    const ok = await store.restoreEncryptedRecoveryBackup(envelope);
    if (!ok) {
      res.status(400).json({ success: false, error: 'Invalid or corrupted recovery payload.' });
      return;
    }
    await logAdminAction(req, 'FULL_RECOVERY_RESTORE', 'backup', 'system', 'Restored full encrypted recovery archive');
    res.json({ success: true, message: 'Full database recovery archive restored cleanly.' });
  } catch (err: any) {
    if (err?.message?.includes('BACKUP_ENCRYPTION_KEY')) {
      res.status(503).json({ success: false, error: err.message });
      return;
    }
    if (err?.message?.includes('Unsupported state') || err?.message?.includes('Invalid encrypted')) {
      res.status(400).json({ success: false, error: 'Decryption failed: invalid key or tampered recovery archive.' });
      return;
    }
    next(err);
  }
};
