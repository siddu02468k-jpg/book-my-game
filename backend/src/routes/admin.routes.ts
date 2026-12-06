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
  listAdminUsers,
  updateAdminUserRole,
  listAdminLoginLogs,
  listAdminSports,
  toggleAdminSport,
} from '../controllers/admin.controller';

const router = Router();

// Every admin route requires a valid JWT + verified Admin identity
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
router.get('/users', listAdminUsers);
router.put('/users/:id/role', updateAdminUserRole);
router.get('/login-logs', listAdminLoginLogs);
router.get('/sports', listAdminSports);
router.put('/sports/:id/toggle', toggleAdminSport);

export default router;
