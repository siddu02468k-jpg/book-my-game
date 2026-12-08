import { Request, Response } from 'express';
import crypto from 'crypto';
import https from 'https';
import jwt from 'jsonwebtoken';
import { store } from '../db/store';
import {
  getJwtSecret,
  AuthenticatedRequest,
  isConfiguredAdminBootstrapEmail,
  revokeJwtToken,
} from '../middleware/auth';
import { User } from '../types';

interface GoogleTokenPayload {
  sub: string;
  email: string;
  email_verified: boolean | string;
  name?: string;
  given_name?: string;
  picture?: string;
  aud?: string;
}

function getConfiguredGoogleClientId(): string {
  return (process.env.GOOGLE_CLIENT_ID || process.env.VITE_GOOGLE_CLIENT_ID || '').trim();
}

/** Verify a Google Identity Services ID token directly with Google's servers */
async function verifyGoogleIdToken(
  idToken: string,
  expectedClientId: string
): Promise<{ valid: boolean; payload?: GoogleTokenPayload; error?: string }> {
  const token = String(idToken || '').trim();
  if (!token || token.split('.').length !== 3) {
    return { valid: false, error: 'Invalid Google Sign-In token.' };
  }

  return new Promise((resolve) => {
    const url = `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(token)}`;
    https
      .get(url, (res) => {
        let raw = '';
        res.on('data', (chunk) => {
          raw += chunk;
        });
        res.on('end', () => {
          try {
            const payload: GoogleTokenPayload = JSON.parse(raw);
            if (res.statusCode !== 200 || !payload.email || !payload.sub) {
              resolve({ valid: false, error: 'Google account verification failed.' });
              return;
            }

            if (payload.email_verified !== true && payload.email_verified !== 'true') {
              resolve({ valid: false, error: 'Your Google email address is not verified.' });
              return;
            }

            if (payload.aud !== expectedClientId) {
              resolve({ valid: false, error: 'Google token audience does not match this app.' });
              return;
            }

            resolve({ valid: true, payload });
          } catch {
            resolve({ valid: false, error: 'Could not parse Google verification response.' });
          }
        });
      })
      .on('error', (err) => {
        resolve({ valid: false, error: `Could not reach Google servers: ${err.message}` });
      });
  });
}

function serializeUser(user: User) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    phone: user.phone,
    avatarUrl: user.avatarUrl,
    role: user.role,
    isAdmin: user.role === 'admin',
    authProvider: 'google' as const,
    emailVerified: Boolean(user.emailVerified ?? true),
    googleId: user.googleId,
    lastLoginAt: user.lastLoginAt,
    loginCount: user.loginCount || 0,
    createdAt: user.createdAt
  };
}

function issueSignedSessionToken(user: User): string {
  const jti = crypto.randomUUID();
  return jwt.sign(
    { id: user.id, email: user.email, name: user.name, role: user.role, jti },
    getJwtSecret(),
    { expiresIn: '7d' }
  );
}

/** Public auth config so the frontend knows whether Google OAuth Client ID is configured */
export const getAuthConfig = (_req: Request, res: Response): void => {
  const googleClientId = getConfiguredGoogleClientId();
  res.json({
    success: true,
    data: {
      googleClientId,
      googleConfigured: Boolean(googleClientId)
    }
  });
};

/**
 * Official Google Sign-In / Sign-Up:
 * Verifies Google ID token with Google, stores/updates user + login record in backend store,
 * and returns a signed session JWT with jti revocation support.
 */
export const googleAuth = async (req: Request, res: Response): Promise<void> => {
  try {
    const expectedClientId = getConfiguredGoogleClientId();
    if (!expectedClientId) {
      res.status(503).json({
        success: false,
        error: 'Google OAuth Client ID is not configured on the server.'
      });
      return;
    }

    const { credential, role } = req.body;

    if (role === 'admin') {
      res.status(403).json({
        success: false,
        error: 'Users cannot self-assign administrator privileges.',
      });
      return;
    }

    if (!credential || typeof credential !== 'string') {
      res.status(400).json({
        success: false,
        error: 'Official Google Sign-In credential is required.',
      });
      return;
    }

    const googleCheck = await verifyGoogleIdToken(credential, expectedClientId);
    if (!googleCheck.valid || !googleCheck.payload) {
      res.status(401).json({
        success: false,
        error: googleCheck.error || 'Google Sign-In verification failed.',
      });
      return;
    }

    const payload = googleCheck.payload;
    const cleanEmail = payload.email.trim().toLowerCase();
    const googleName = (payload.name || payload.given_name || cleanEmail.split('@')[0]).trim();
    const googlePicture = payload.picture || '';
    const googleSub = payload.sub;
    const requestedRole: 'player' | 'owner' = role === 'owner' ? 'owner' : 'player';
    const nowIso = new Date().toISOString();

    let user = await store.findUserByEmail(cleanEmail);
    if (user) {
      user.name = googleName || user.name;
      if (googlePicture) {
        user.avatarUrl = googlePicture;
      }
      user.authProvider = 'google';
      user.googleId = googleSub;
      user.emailVerified = true;
      user.lastLoginAt = nowIso;
      user.loginCount = (user.loginCount || 0) + 1;
      // Preserve explicit DB role ('admin' stays 'admin' unless demoted; demoted users are never auto-re-promoted by email)
      if (user.role !== 'admin') {
        user.role = requestedRole;
      }
      user = await store.updateUser(user);
    } else {
      // Initial bootstrap: only new accounts matching explicit ADMIN_EMAILS receive initial admin role
      const initialRole: 'player' | 'owner' | 'admin' = isConfiguredAdminBootstrapEmail(cleanEmail)
        ? 'admin'
        : requestedRole;
      user = await store.createUser({
        id: `usr_g_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
        name: googleName,
        email: cleanEmail,
        avatarUrl: googlePicture || `https://api.dicebear.com/7.x/initials/svg?seed=${encodeURIComponent(googleName)}`,
        role: initialRole,
        authProvider: 'google',
        googleId: googleSub,
        emailVerified: true,
        phone: '',
        lastLoginAt: nowIso,
        loginCount: 1,
        createdAt: nowIso,
      });
    }

    await store.recordLoginEvent({
      id: `lgn_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
      userId: user.id,
      email: user.email,
      phone: user.phone || '',
      role: user.role,
      googleId: user.googleId,
      verifiedByGoogle: true,
      verifiedByPhoneOtp: false,
      loggedInAt: nowIso,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });

    const token = issueSignedSessionToken(user);

    res.json({
      success: true,
      message: 'Signed in with Google successfully.',
      data: {
        token,
        user: serializeUser(user),
      },
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message || 'Server error during Google authentication.' });
  }
};

export const getProfile = async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    if (!req.userId) {
      res.status(401).json({ success: false, error: 'Unauthorized' });
      return;
    }

    const user = await store.findUserById(req.userId);
    if (!user) {
      res.status(404).json({ success: false, error: 'User profile not found' });
      return;
    }

    res.json({
      success: true,
      data: serializeUser(user),
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message || 'Error fetching user profile' });
  }
};

export const refreshSessionToken = async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  if (!req.userId) {
    res.status(401).json({ success: false, error: 'Unauthorized' });
    return;
  }
  const user = await store.findUserById(req.userId);
  if (!user) {
    res.status(404).json({ success: false, error: 'User not found' });
    return;
  }

  await revokeJwtToken(req.tokenJti, req.tokenExp);
  const newToken = issueSignedSessionToken(user);
  res.json({
    success: true,
    data: {
      token: newToken,
      user: serializeUser(user),
    },
  });
};

export const logoutSession = async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  await revokeJwtToken(req.tokenJti, req.tokenExp);
  res.json({
    success: true,
    message: 'Signed out cleanly on server.',
  });
};
