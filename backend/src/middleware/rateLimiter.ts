import { Request, Response, NextFunction } from 'express';

interface RateLimitRecord {
  count: number;
  resetTime: number;
}

const ipRequestMap = new Map<string, RateLimitRecord>();
const authRequestMap = new Map<string, RateLimitRecord>();
const bookingRequestMap = new Map<string, RateLimitRecord>();

// Periodic memory garbage collection every 5 minutes
setInterval(() => {
  const now = Date.now();
  for (const map of [ipRequestMap, authRequestMap, bookingRequestMap]) {
    for (const [ip, record] of map.entries()) {
      if (now > record.resetTime) {
        map.delete(ip);
      }
    }
  }
}, 300000).unref();

function getClientIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string') {
    return forwarded.split(',')[0].trim();
  }
  return req.socket.remoteAddress || req.ip || '127.0.0.1';
}

function createLimiter(
  storeMap: Map<string, RateLimitRecord>,
  windowMs: number,
  maxRequests: number,
  headerPrefix: string,
  messagePrefix: string
) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const ip = getClientIp(req);
    const now = Date.now();

    const record = storeMap.get(ip) || { count: 0, resetTime: now + windowMs };
    if (now > record.resetTime) {
      record.count = 1;
      record.resetTime = now + windowMs;
    } else {
      record.count++;
    }
    storeMap.set(ip, record);

    res.setHeader(`X-${headerPrefix}-Limit`, maxRequests);
    res.setHeader(`X-${headerPrefix}-Remaining`, Math.max(0, maxRequests - record.count));
    res.setHeader(`X-${headerPrefix}-Reset`, Math.ceil(record.resetTime / 1000));

    if (record.count > maxRequests) {
      const retryAfter = Math.ceil((record.resetTime - now) / 1000);
      res.setHeader('Retry-After', retryAfter);
      res.status(429).json({
        success: false,
        error: `${messagePrefix} Please retry in ${retryAfter} seconds.`,
        retryAfter
      });
      return;
    }

    next();
  };
}

/** General API Rate Limiter: 180 req/min */
export const apiRateLimiter = createLimiter(
  ipRequestMap,
  60 * 1000,
  180,
  'RateLimit',
  'Too many requests from your IP.'
);

/** Auth Rate Limiter: 20 req / 15 min */
export const authRateLimiter = createLimiter(
  authRequestMap,
  15 * 60 * 1000,
  20,
  'AuthRateLimit',
  'Too many authentication attempts.'
);

/** Booking & Payment Rate Limiter: 25 req / min */
export const bookingRateLimiter = createLimiter(
  bookingRequestMap,
  60 * 1000,
  25,
  'BookingRateLimit',
  'Too many booking or payment attempts.'
);
