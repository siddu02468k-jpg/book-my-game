import { Router } from 'express';
import {
  getPaymentConfig,
  createPaymentOrder,
  verifyRazorpayPayment,
  submitDirectUpiUtr,
  refundBookingPayment,
  confirmManualRefund,
  getManualRefundAudits,
  handleRazorpayWebhook,
} from '../controllers/payments.controller';
import { authenticateToken, optionalAuthenticateToken, requireOwnerOrAdmin } from '../middleware/auth';
import { bookingRateLimiter } from '../middleware/rateLimiter';

const router = Router();

router.get('/config', getPaymentConfig);
router.post('/create-order', bookingRateLimiter, optionalAuthenticateToken, createPaymentOrder);
router.post('/verify', bookingRateLimiter, optionalAuthenticateToken, verifyRazorpayPayment);
router.post('/submit-upi', bookingRateLimiter, optionalAuthenticateToken, submitDirectUpiUtr);
router.post('/refund', bookingRateLimiter, authenticateToken, requireOwnerOrAdmin, refundBookingPayment);
router.post('/refund/confirm-manual', bookingRateLimiter, authenticateToken, requireOwnerOrAdmin, confirmManualRefund);
router.get('/refund/audits', authenticateToken, requireOwnerOrAdmin, getManualRefundAudits);
router.post('/webhook', handleRazorpayWebhook);

export default router;
