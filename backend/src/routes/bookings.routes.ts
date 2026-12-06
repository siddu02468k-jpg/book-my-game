import { Router } from 'express';
import { createBooking, getMyBookings, cancelBooking } from '../controllers/bookings.controller';
import { authenticateToken, optionalAuthenticateToken } from '../middleware/auth';
import { bookingRateLimiter } from '../middleware/rateLimiter';

const router = Router();

router.post('/', bookingRateLimiter, optionalAuthenticateToken, createBooking);
router.get('/my', authenticateToken, getMyBookings);
router.put('/:id/cancel', authenticateToken, cancelBooking);

export default router;
