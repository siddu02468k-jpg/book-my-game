import { Request, Response } from 'express';
import crypto from 'crypto';
import { store } from '../db/store';
import { AuthenticatedRequest } from '../middleware/auth';
import { Review } from '../types';
import { getIstNowParts, isValidDateString } from '../utils/validation';

export const getVenues = (req: Request, res: Response): void => {
  const sport = req.query.sport as string | undefined;
  const area = req.query.area as string | undefined;
  const search = req.query.search as string | undefined;
  const sort = req.query.sort as string | undefined;

  const venues = store.getVenues({ sport, area, search, sort });
  res.json({ success: true, count: venues.length, data: venues });
};

export const getVenueBySlug = (req: Request, res: Response): void => {
  const slug = Array.isArray(req.params.slug) ? req.params.slug[0] : req.params.slug;
  const venue = store.getVenueBySlug(slug);

  if (!venue) {
    res.status(404).json({ success: false, error: 'Venue not found' });
    return;
  }

  const reviews = store.getVenueReviews(venue.id);
  res.json({ success: true, data: { ...venue, reviews } });
};

export const getVenueSlots = (req: AuthenticatedRequest, res: Response): void => {
  const venueId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const date = (req.query.date as string) || getIstNowParts().dateStr;

  if (!isValidDateString(date)) {
    res.status(400).json({ success: false, error: 'Invalid date parameter (expected YYYY-MM-DD).' });
    return;
  }

  const venue = store.getVenueById(venueId);
  const isOwnerOrAdmin = Boolean(
    venue && req.userId && (venue.ownerId === req.userId || req.userIsAdmin || req.userRole === 'admin')
  );
  if (!venue || (!isOwnerOrAdmin && (!venue.isActive || !venue.isVerified || venue.verificationStatus !== 'verified'))) {
    res.status(404).json({ success: false, error: 'Venue not found or unavailable.' });
    return;
  }

  const slots = store.getVenueSlots(venueId, date);
  res.json({ success: true, venueId, date, data: slots });
};

export const getSports = (_req: Request, res: Response): void => {
  const sports = store.getSports();
  res.json({ success: true, data: sports });
};

export const getAreas = (_req: Request, res: Response): void => {
  const venues = store.getVenues();
  const venueAreas = Array.from(new Set(venues.map(v => v.area)));
  const defaultAreas = [
    'Budhawarpet',
    'Joharapuram',
    'B-Camp',
    'Gayatri Estate',
    'Venkayapalli',
    'Collectorate Road',
    'Nandyal Road'
  ];
  const combined = Array.from(new Set([...defaultAreas, ...venueAreas])).filter(Boolean);
  res.json({ success: true, data: combined });
};

export const addVenueReview = (req: AuthenticatedRequest, res: Response): void => {
  if (!req.userId) {
    res.status(401).json({ success: false, error: 'Please sign in to submit a venue review.' });
    return;
  }

  const venueId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const { rating, comment, authorName } = req.body;

  if (!rating || !comment || String(comment).trim().length < 3) {
    res.status(400).json({ success: false, error: 'Rating (1-5) and a comment are required.' });
    return;
  }

  const venue = store.getVenueById(venueId);
  if (!venue || !venue.isVerified) {
    res.status(404).json({ success: false, error: 'Venue not found.' });
    return;
  }

  const sanitizedComment = String(comment)
    .replace(/<[^>]*>?/gm, '')
    .trim()
    .slice(0, 500);

  const numericRating = Math.min(5, Math.max(1, Math.round(Number(rating) || 5)));
  const user = store.findUserById(req.userId);
  const safeAuthor = String(authorName || user?.name || 'Verified Player')
    .replace(/<[^>]*>?/gm, '')
    .trim()
    .slice(0, 50);

  const newReview: Review = {
    id: `rev_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
    venueId,
    userId: req.userId,
    authorName: safeAuthor,
    rating: numericRating,
    comment: sanitizedComment,
    createdAt: new Date().toISOString()
  };

  const created = store.addReview(newReview);
  res.status(201).json({
    success: true,
    message: 'Review posted successfully',
    data: created,
    updatedVenueRating: venue.rating
  });
};
