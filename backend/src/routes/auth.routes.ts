import { Router } from 'express';
import {
  getAuthConfig,
  googleAuth,
  getProfile,
  refreshSessionToken,
  logoutSession
} from '../controllers/auth.controller';
import { authenticateToken } from '../middleware/auth';
import { authRateLimiter } from '../middleware/rateLimiter';

const router = Router();

router.get('/config', getAuthConfig);
router.post('/google', authRateLimiter, googleAuth);
router.get('/me', authenticateToken, getProfile);
router.post('/refresh', authenticateToken, refreshSessionToken);
router.post('/logout', authenticateToken, logoutSession);

export default router;
