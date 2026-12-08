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
    throw new Error('CRITICAL SECURITY: JWT_SECRET environment variable must be >= 32 characters in production.');
  }

  if (!cachedRuntimeSecret) {
    console.warn('⚠️ [AUTH] JWT_SECRET not configured (>=32 chars). Using ephemeral random secret for non-production process.');
    cachedRuntimeSecret = crypto.randomBytes(64).toString('hex');
  }
  return cachedRuntimeSecret;
}

/**
 * Reads explicit ADMIN_EMAILS configured by the operator.
 * No hardcoded administrator identities are granted privileges in production.
 * Used ONLY when bootstrapping an initial administrator account.
 */
export function getConfiguredAdminEmails(): string[] {
  return (process.env.ADMIN_EMAILS || '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

export function isConfiguredAdminBootstrapEmail(email?: string): boolean {
  if (!email) return false;
  const clean = email.trim().toLowerCase();
  return getConfiguredAdminEmails().includes(clean);
}

export async function revokeJwtToken(jti?: string, expSeconds?: number): Promise<void> {
  if (!jti) return;
  const expiresAtMs = expSeconds ? expSeconds * 1000 : Date.now() + 14 * 24 * 60 * 60 * 1000;
  await store.revokeToken(jti, expiresAtMs);
}

export interface AuthenticatedRequest extends Request {
  userId?: string;
  userEmail?: string;
  userRole?: 'player' | 'owner' | 'admin';
  userIsAdmin?: boolean;
  tokenJti?: string;
  tokenExp?: number;
}

export const authenticateToken = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;

    if (!token) {
      res.status(401).json({
        success: false,
        error: 'Access token required. Please sign in.',
      });
      return;
    }

    let decoded: any;
    try {
      decoded = jwt.verify(token, getJwtSecret());
    } catch {
      res.status(403).json({
        success: false,
        error: 'Invalid or expired authentication token.',
      });
      return;
    }

    if (!decoded?.id) {
      res.status(403).json({
        success: false,
        error: 'Invalid or expired authentication token.',
      });
      return;
    }

    if (decoded.jti && (await store.isTokenRevoked(decoded.jti))) {
      res.status(401).json({
        success: false,
        error: 'Session has been signed out. Please sign in again.',
      });
      return;
    }

    const liveUser = await store.findUserById(decoded.id);
    if (!liveUser) {
      res.status(401).json({
        success: false,
        error: 'Account session is no longer valid. Please sign in again.',
      });
      return;
    }

    if (liveUser.tokenValidAfter && typeof decoded.iat === 'number' && decoded.iat * 1000 < liveUser.tokenValidAfter) {
      res.status(401).json({
        success: false,
        error: 'Your session privileges changed or were revoked. Please sign in again.',
      });
      return;
    }

    req.userId = liveUser.id;
    req.userEmail = liveUser.email;
    req.userRole = liveUser.role;
    // Strictly authorize from database role so demoted administrators lose access immediately
    req.userIsAdmin = liveUser.role === 'admin';
    req.tokenJti = decoded.jti;
    req.tokenExp = decoded.exp;
    next();
  } catch (err) {
    next(err);
  }
};

export const optionalAuthenticateToken = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  const authHeader = req.headers['authorization'];
  if (!authHeader) {
    next();
    return;
  }
  await authenticateToken(req, res, next);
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
      error: 'Facility Owner or Administrator privileges required.',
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
      error: 'Admin privileges required.',
    });
    return;
  }
  next();
};
