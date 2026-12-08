import { Router } from 'express';
import { authenticateToken, requireAdmin } from '../middleware/auth';
import {
  getAdminOverview,
  listAdminVenues,
  verifyAdminVenue,
  toggleAdminVenueActive,
  toggleAdminVenueFeatured,
  settleAdminVenueCommission,
  deleteAdminVenue,
  listAdminBookings,
  updateAdminBookingStatus,
  confirmAdminBookingPayment,
  listAdminUsers,
  updateAdminUserRole,
  listAdminLoginLogs,
  listAdminAuditLogs,
  getAdminCommissionsReport,
  listAdminSports,
  toggleAdminSport,
  exportFullRecoveryBackup,
  restoreFullRecoveryBackup,
} from '../controllers/admin.controller';

const router = Router();

router.use(authenticateToken, requireAdmin);

router.get('/overview', getAdminOverview);
router.get('/venues', listAdminVenues);
router.put('/venues/:id/verify', verifyAdminVenue);
router.put('/venues/:id/toggle-active', toggleAdminVenueActive);
router.put('/venues/:id/toggle-featured', toggleAdminVenueFeatured);
router.post('/venues/:id/settle-commission', settleAdminVenueCommission);
router.delete('/venues/:id', deleteAdminVenue);
router.get('/bookings', listAdminBookings);
router.put('/bookings/:id/status', updateAdminBookingStatus);
router.put('/bookings/:id/confirm-payment', confirmAdminBookingPayment);
router.get('/users', listAdminUsers);
router.put('/users/:id/role', updateAdminUserRole);
router.get('/login-logs', listAdminLoginLogs);
router.get('/audit-logs', listAdminAuditLogs);
router.get('/commissions', getAdminCommissionsReport);
router.get('/sports', listAdminSports);
router.put('/sports/:id/toggle', toggleAdminSport);
router.get('/recovery/backup', exportFullRecoveryBackup);
router.post('/recovery/restore', restoreFullRecoveryBackup);

export default router;
