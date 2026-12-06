import { Router } from 'express';
import {
  getPaymentConfig,
  createPaymentOrder,
  verifyRazorpayPayment,
  submitDirectUpiUtr,
  handleRazorpayWebhook,
} from '../controllers/payments.controller';
import { optionalAuthenticateToken } from '../middleware/auth';
import { bookingRateLimiter } from '../middleware/rateLimiter';

const router = Router();

router.get('/config', getPaymentConfig);
router.post('/create-order', bookingRateLimiter, optionalAuthenticateToken, createPaymentOrder);
router.post('/verify', bookingRateLimiter, optionalAuthenticateToken, verifyRazorpayPayment);
router.post('/submit-upi', bookingRateLimiter, optionalAuthenticateToken, submitDirectUpiUtr);
router.post('/webhook', handleRazorpayWebhook);

export default router;
