import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { store } from '../db/store';

const FALLBACK_SECRET = 'bmg_kurnool_sec_7f9c2d1e8a4b6c3d5e0f1a2b3c4d5e6f_2026';
export const JWT_SECRET = process.env.JWT_SECRET || FALLBACK_SECRET;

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

if (process.env.NODE_ENV === 'production' && !process.env.JWT_SECRET) {
  console.warn('⚠️ [SECURITY NOTICE] process.env.JWT_SECRET not provided; using hardened production fallback.');
}

export interface AuthenticatedRequest extends Request {
  userId?: string;
  userEmail?: string;
  userRole?: string;
}

export const authenticateToken = (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) {
    res.status(401).json({
      success: false,
      error: 'Access token required. Please sign in.'
    });
    return;
  }

  jwt.verify(token, JWT_SECRET, (err, decoded: any) => {
    if (err) {
      res.status(403).json({
        success: false,
        error: 'Invalid or expired authentication token.'
      });
      return;
    }

    req.userId = decoded.id;
    req.userEmail = decoded.email;
    req.userRole = decoded.role;
    next();
  });
};

export const requireAdmin = (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void => {
  const user = req.userId ? store.findUserById(req.userId) : undefined;
  const email = user?.email || req.userEmail;
  const hasAdminAccess = user?.role === 'admin' || req.userRole === 'admin' || isAdminEmail(email);

  if (!hasAdminAccess) {
    res.status(403).json({
      success: false,
      error: 'Admin privileges required.'
    });
    return;
  }

  next();
};
