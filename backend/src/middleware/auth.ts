import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { store } from '../db/store';

let cachedRuntimeSecret: string | null = null;

export function getJwtSecret(): string {
  const envSecret = (process.env.JWT_SECRET || '').trim();
  if (envSecret.length >= 32) {
    return envSecret;
  }

  if (process.env.NODE_ENV === 'production') {
    console.error(
      '🚨 [CRITICAL SECURITY] JWT_SECRET env var missing or shorter than 32 chars in production! Generating ephemeral process-only key (tokens reset on restart). Set JWT_SECRET in production environment!'
    );
  } else if (!cachedRuntimeSecret) {
    console.warn('⚠️ [AUTH] JWT_SECRET not configured (>=32 chars). Using ephemeral random secret for this process.');
  }

  if (!cachedRuntimeSecret) {
    cachedRuntimeSecret = crypto.randomBytes(64).toString('hex');
  }
  return cachedRuntimeSecret;
}

const DEFAULT_ADMIN_EMAILS = ['bookmygame07@gmail.com', 'siddu02468k@gmail.com'];

export function isAdminEmail(email?: string): boolean {
  if (!email) return false;
  const clean = email.trim().toLowerCase();
  const configured = (process.env.ADMIN_EMAILS || '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  return DEFAULT_ADMIN_EMAILS.includes(clean) || configured.includes(clean);
}

// Server-side JTI revocation store (clears expired tokens periodically)
const revokedTokens = new Map<string, number>();

export function revokeJwtToken(jti?: string, expSeconds?: number): void {
  if (!jti) return;
  const expiresAtMs = expSeconds ? expSeconds * 1000 : Date.now() + 14 * 24 * 60 * 60 * 1000;
  revokedTokens.set(jti, expiresAtMs);
}

setInterval(() => {
  const now = Date.now();
  for (const [jti, exp] of revokedTokens.entries()) {
    if (now > exp) {
      revokedTokens.delete(jti);
    }
  }
}, 60 * 60 * 1000).unref();

export interface AuthenticatedRequest extends Request {
  userId?: string;
  userEmail?: string;
  userRole?: 'player' | 'owner' | 'admin';
  userIsAdmin?: boolean;
  tokenJti?: string;
  tokenExp?: number;
}

export const authenticateToken = (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;

  if (!token) {
    res.status(401).json({
      success: false,
      error: 'Access token required. Please sign in.'
    });
    return;
  }

  jwt.verify(token, getJwtSecret(), (err, decoded: any) => {
    if (err || !decoded?.id) {
      res.status(403).json({
        success: false,
        error: 'Invalid or expired authentication token.'
      });
      return;
    }

    if (decoded.jti && revokedTokens.has(decoded.jti)) {
      res.status(401).json({
        success: false,
        error: 'Session has been signed out. Please sign in again.'
      });
      return;
    }

    // Revalidate against live user store so deleted/demoted accounts cannot use stale claims
    const liveUser = store.findUserById(decoded.id);
    if (!liveUser) {
      res.status(401).json({
        success: false,
        error: 'Account session is no longer valid. Please sign in again.'
      });
      return;
    }

    req.userId = liveUser.id;
    req.userEmail = liveUser.email;
    req.userRole = liveUser.role;
    req.userIsAdmin = liveUser.role === 'admin' || isAdminEmail(liveUser.email);
    req.tokenJti = decoded.jti;
    req.tokenExp = decoded.exp;
    next();
  });
};

/**
 * Optional auth helper: attaches verified user identity if Bearer token exists;
 * rejects explicitly invalid tokens instead of silently downgrading spoofed headers.
 */
export const optionalAuthenticateToken = (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void => {
  const authHeader = req.headers['authorization'];
  if (!authHeader) {
    next();
    return;
  }
  authenticateToken(req, res, next);
};

export const requireOwnerOrAdmin = (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void => {
  if (!req.userId) {
    res.status(401).json({ success: false, error: 'Authentication required.' });
    return;
  }
  if (req.userRole !== 'owner' && !req.userIsAdmin) {
    res.status(403).json({
      success: false,
      error: 'Facility Owner or Administrator privileges required.'
    });
    return;
  }
  next();
};

export const requireAdmin = (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void => {
  if (!req.userId) {
    res.status(401).json({ success: false, error: 'Authentication required.' });
    return;
  }
  if (!req.userIsAdmin && req.userRole !== 'admin') {
    res.status(403).json({
      success: false,
      error: 'Admin privileges required.'
    });
    return;
  }
  next();
};
