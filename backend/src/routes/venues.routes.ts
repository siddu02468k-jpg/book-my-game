import { Router } from 'express';
import {
  getVenues,
  getVenueBySlug,
  getVenueSlots,
  getVenueResources,
  getSports,
  getAreas,
  addVenueReview
} from '../controllers/venues.controller';
import { authenticateToken, optionalAuthenticateToken } from '../middleware/auth';

const router = Router();

router.get('/', getVenues);
router.get('/sports/list', getSports);
router.get('/areas/list', getAreas);
router.get('/:id/resources', optionalAuthenticateToken, getVenueResources);
router.get('/:id/slots', optionalAuthenticateToken, getVenueSlots);
router.get('/:slug', getVenueBySlug);

// Require authenticated session to submit genuine reviews
router.post('/:id/reviews', authenticateToken, addVenueReview);

export default router;
