import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import { store } from '../db/store';
import { AuthenticatedRequest } from '../middleware/auth';
import { Review } from '../types';
import { getIstNowParts, isValidDateString } from '../utils/validation';

export const getVenues = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const sport = req.query.sport as string | undefined;
    const area = req.query.area as string | undefined;
    const search = req.query.search as string | undefined;
    const sort = req.query.sort as string | undefined;

    const venues = await store.getVenues({ sport, area, search, sort });
    res.json({ success: true, count: venues.length, data: venues });
  } catch (err) {
    next(err);
  }
};

export const getVenueBySlug = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const slug = Array.isArray(req.params.slug) ? req.params.slug[0] : req.params.slug;
    const venue = await store.getVenueBySlug(slug);

    if (!venue) {
      res.status(404).json({ success: false, error: 'Venue not found' });
      return;
    }

    const reviews = await store.getVenueReviews(venue.id);
    res.json({ success: true, data: { ...venue, reviews } });
  } catch (err) {
    next(err);
  }
};

export const getVenueSlots = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const venueId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const date = (req.query.date as string) || getIstNowParts().dateStr;
    const resourceId = req.query.resourceId ? String(req.query.resourceId).trim() : undefined;
    const withLights = req.query.withLights === 'true';

    if (!isValidDateString(date)) {
      res.status(400).json({ success: false, error: 'Invalid date parameter (expected YYYY-MM-DD).' });
      return;
    }

    const venue = await store.getVenueById(venueId);
    const isOwnerOrAdmin = Boolean(
      venue && req.userId && (venue.ownerId === req.userId || req.userIsAdmin || req.userRole === 'admin')
    );
    if (!venue || (!isOwnerOrAdmin && (!venue.isActive || !venue.isVerified || venue.verificationStatus !== 'verified'))) {
      res.status(404).json({ success: false, error: 'Venue not found or unavailable.' });
      return;
    }

    const slots = await store.getVenueSlots(venueId, date, resourceId, withLights);
    res.json({ success: true, venueId, resourceId, withLights, date, data: slots });
  } catch (err) {
    next(err);
  }
};

export const getVenueResources = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const venueId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const includeUnavailable = req.query.includeUnavailable !== 'false';
    const venue = await store.getVenueById(venueId);
    const isOwnerOrAdmin = Boolean(
      venue && req.userId && (venue.ownerId === req.userId || req.userIsAdmin || req.userRole === 'admin')
    );
    if (!venue || (!isOwnerOrAdmin && (!venue.isActive || !venue.isVerified || venue.verificationStatus !== 'verified'))) {
      res.status(404).json({ success: false, error: 'Venue not found or unavailable.' });
      return;
    }
    const resources = await store.getVenueResources(venueId, includeUnavailable);
    res.json({ success: true, venueId, count: resources.length, data: resources });
  } catch (err) {
    next(err);
  }
};

export const getSports = async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const sports = await store.getSports();
    res.json({ success: true, data: sports });
  } catch (err) {
    next(err);
  }
};

export const getAreas = async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const venues = await store.getVenues();
    const venueAreas = Array.from(new Set(venues.map((v) => v.area)));
    const defaultAreas = [
      'Budhawarpet',
      'Joharapuram',
      'B-Camp',
      'Gayatri Estate',
      'Venkayapalli',
      'Collectorate Road',
      'Nandyal Road',
    ];
    const combined = Array.from(new Set([...defaultAreas, ...venueAreas])).filter(Boolean);
    res.json({ success: true, data: combined });
  } catch (err) {
    next(err);
  }
};

export const addVenueReview = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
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

    const venue = await store.getVenueById(venueId);
    if (!venue || !venue.isVerified) {
      res.status(404).json({ success: false, error: 'Venue not found.' });
      return;
    }

    const sanitizedComment = String(comment)
      .replace(/<[^>]*>?/gm, '')
      .trim()
      .slice(0, 500);

    const numericRating = Math.min(5, Math.max(1, Math.round(Number(rating) || 5)));
    const user = await store.findUserById(req.userId);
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
      createdAt: new Date().toISOString(),
    };

    const created = await store.addReview(newReview);
    const refreshedVenue = await store.getVenueById(venueId);
    res.status(201).json({
      success: true,
      message: 'Review posted successfully',
      data: created,
      updatedVenueRating: refreshedVenue?.rating ?? venue.rating,
    });
  } catch (err) {
    next(err);
  }
};
