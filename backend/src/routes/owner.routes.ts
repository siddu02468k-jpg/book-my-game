import { Router } from 'express';
import {
  getOwnerVenues,
  addOwnerVenue,
  updateOwnerVenue,
  deleteOwnerVenue,
  toggleVenueActive,
  getOwnerBookings,
  updateBookingStatus,
  confirmOwnerUpiPayment,
  verifyPass,
  becomeOwner,
  updateVenueUpi,
  settleCommission,
  getOwnerCommissionReport,
  exportBackup,
  restoreBackup,
  getSystemHealth,
  blockVenueSlot,
  unblockVenueSlot,
  getBlockedVenueSlots,
  getOwnerVenueResources,
  createOwnerResource,
  updateOwnerResource,
  toggleOwnerResource,
  setResourceMaintenance,
  deleteOwnerResource,
  getAdminVenues,
  verifyVenueByAdmin
} from '../controllers/owner.controller';
import { authenticateToken, requireOwnerOrAdmin, requireAdmin } from '../middleware/auth';

const router = Router();

// Strictly require verified JWT on ALL owner routes (no header bypass)
router.use(authenticateToken);

// Authenticated user self-upgrade to Owner
router.post('/become', becomeOwner);

// Strictly Owner or Admin scoped routes
router.get('/venues', requireOwnerOrAdmin, getOwnerVenues);
router.post('/venues', requireOwnerOrAdmin, addOwnerVenue);
router.put('/venues/:id', requireOwnerOrAdmin, updateOwnerVenue);
router.delete('/venues/:id', requireOwnerOrAdmin, deleteOwnerVenue);
router.put('/venues/:id/toggle', requireOwnerOrAdmin, toggleVenueActive);
router.put('/venues/:id/upi', requireOwnerOrAdmin, updateVenueUpi);
router.post('/venues/:id/settle-commission', requireOwnerOrAdmin, settleCommission);
router.post('/venues/:id/block-slot', requireOwnerOrAdmin, blockVenueSlot);
router.post('/venues/:id/unblock-slot', requireOwnerOrAdmin, unblockVenueSlot);
router.get('/venues/:id/blocked-slots', requireOwnerOrAdmin, getBlockedVenueSlots);
router.get('/venues/:id/resources', requireOwnerOrAdmin, getOwnerVenueResources);
router.post('/venues/:id/resources', requireOwnerOrAdmin, createOwnerResource);
router.put('/venues/:id/resources/:resourceId', requireOwnerOrAdmin, updateOwnerResource);
router.put('/venues/:id/resources/:resourceId/toggle', requireOwnerOrAdmin, toggleOwnerResource);
router.put('/venues/:id/resources/:resourceId/maintenance', requireOwnerOrAdmin, setResourceMaintenance);
router.delete('/venues/:id/resources/:resourceId', requireOwnerOrAdmin, deleteOwnerResource);
router.get('/bookings', requireOwnerOrAdmin, getOwnerBookings);
router.put('/bookings/:id/status', requireOwnerOrAdmin, updateBookingStatus);
router.put('/bookings/:id/confirm-payment', requireOwnerOrAdmin, confirmOwnerUpiPayment);
router.post('/verify-pass', requireOwnerOrAdmin, verifyPass);
router.get('/commission-report', requireOwnerOrAdmin, getOwnerCommissionReport);

// Admin-only system controls
router.get('/backup/export', requireAdmin, exportBackup);
router.post('/backup/restore', requireAdmin, restoreBackup);
router.get('/system-health', requireAdmin, getSystemHealth);
router.get('/admin/venues', requireAdmin, getAdminVenues);
router.put('/admin/venues/:id/verify', requireAdmin, verifyVenueByAdmin);

export default router;
