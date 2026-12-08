import express, { Request, Response, NextFunction } from 'express';
import http from 'http';
import cors from 'cors';
import dotenv from 'dotenv';
import path from 'path';
import fs from 'fs';

dotenv.config({ path: path.resolve(__dirname, '../.env') });
dotenv.config();

import { assertSafeProductionConfig } from './config/env';
import authRoutes from './routes/auth.routes';
import venuesRoutes from './routes/venues.routes';
import bookingsRoutes from './routes/bookings.routes';
import ownerRoutes from './routes/owner.routes';
import paymentsRoutes from './routes/payments.routes';
import adminRoutes from './routes/admin.routes';
import { initializeStore, store } from './db/store';
import { monitor } from './utils/monitoring';
import { redactSensitiveText } from './utils/validation';
import { apiRateLimiter } from './middleware/rateLimiter';
import { sanitizeInputs } from './middleware/sanitize';

// Validate secrets & database readiness BEFORE initializing HTTP listener
assertSafeProductionConfig();

const app = express();
const PORT = process.env.PORT || 5000;
const IS_PROD = process.env.NODE_ENV === 'production';

app.disable('x-powered-by');
app.set('trust proxy', 1);

const envOrigin = process.env.FRONTEND_URL ? process.env.FRONTEND_URL.trim() : '';

const allowedOrigins: (RegExp | string)[] = [
  /^http:\/\/localhost:\d+$/,
  /^http:\/\/127\.0\.0\.1:\d+$/,
  /^http:\/\/10\.0\.2\.2:\d+$/,
  /\.onrender\.com$/,
  /\.vercel\.app$/,
  /https:\/\/bookmygame\.kurnool\.dev$/,
  ...(envOrigin ? [envOrigin] : []),
];

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin) return callback(null, true);
      const isAllowed = allowedOrigins.some((pattern) =>
        typeof pattern === 'string' ? pattern === origin : pattern.test(origin)
      );
      if (isAllowed || !IS_PROD) {
        callback(null, true);
      } else {
        callback(new Error('Blocked by CORS policy'));
      }
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'X-Requested-With',
      'X-Booking-Access-Token',
      'X-Razorpay-Signature',
      'X-Razorpay-Event-Id',
    ],
  })
);

app.use((_req: Request, res: Response, next: NextFunction) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(self)');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');

  if (IS_PROD) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload');
  }

  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self' 'unsafe-inline' https://accounts.google.com https://apis.google.com https://checkout.razorpay.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://accounts.google.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: https: blob:; connect-src 'self' https: http://localhost:* http://127.0.0.1:*; frame-src https://accounts.google.com https://api.razorpay.com https://checkout.razorpay.com;"
  );

  next();
});

app.use((req: Request, res: Response, next: NextFunction) => {
  const sensitivePatterns = [
    /\.env(\..+)?$/i,
    /\.git(\/|\\)?/i,
    /\.(bak|backup|sql|db|sqlite|log|ts|map)$/i,
    /(data|package|tsconfig)\.json$/i,
  ];

  if (!req.path.startsWith('/api') && sensitivePatterns.some((pat) => pat.test(req.path))) {
    res.status(403).json({ success: false, error: 'Access forbidden: Protected system resource' });
    return;
  }
  next();
});

app.use(
  express.json({
    limit: '5mb',
    verify: (req: any, _res, buf) => {
      req.rawBody = buf;
    },
  })
);
app.use(express.urlencoded({ extended: true, limit: '1mb' }));
app.use(sanitizeInputs);

app.use((req, _res, next) => {
  monitor.recordRequest();
  if (!IS_PROD) {
    console.log(`[${new Date().toISOString()}] ${req.method} ${req.url} - Origin: ${req.headers.origin || 'Direct'}`);
  }
  next();
});

app.get('/api/health', async (_req: Request, res: Response) => {
  try {
    const dbReachable = await store.ping();
    const dbCounts = await store.getCounts();
    const metrics = monitor.getMetrics(dbCounts);
    res.status(dbReachable ? 200 : 503).json({
      status: dbReachable ? metrics.status : 'degraded',
      timestamp: new Date().toISOString(),
      platform: 'Book My Game — Kurnool Sports API',
      uptime: metrics.uptimeFormatted,
      uptimeSeconds: metrics.uptimeSeconds,
      totalRequests: metrics.totalRequests,
      errorCount: metrics.errorCount,
      memory: metrics.memory,
      lastBackup: metrics.lastBackup,
      database: {
        ...dbCounts,
        connected: dbReachable,
      },
    });
  } catch (err: any) {
    res.status(503).json({
      status: 'unhealthy',
      error: IS_PROD ? 'Database health check failed' : err.message,
      timestamp: new Date().toISOString(),
    });
  }
});

app.use('/api', apiRateLimiter);

app.use('/api/auth', authRoutes);
app.use('/api/venues', venuesRoutes);
app.use('/api/bookings', bookingsRoutes);
app.use('/api/owner', ownerRoutes);
app.use('/api/payments', paymentsRoutes);
app.use('/api/admin', adminRoutes);

const frontendDist = path.resolve(__dirname, '..', '..', 'frontend', 'dist');
if (fs.existsSync(frontendDist)) {
  app.use(
    express.static(frontendDist, {
      maxAge: IS_PROD ? '1d' : '0',
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('.html')) {
          res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        }
      },
    })
  );

  app.get('*', (req: Request, res: Response) => {
    if (req.path.startsWith('/api')) {
      res.status(404).json({ success: false, error: 'API endpoint not found' });
      return;
    }
    res.sendFile(path.join(frontendDist, 'index.html'));
  });
} else {
  app.use('/api/*', (_req: Request, res: Response) => {
    res.status(404).json({ success: false, error: 'Endpoint not found' });
  });
}

app.use((err: any, req: Request, res: Response, _next: NextFunction) => {
  const timestamp = new Date().toISOString();
  const status = err.status || 500;
  const safeLog = redactSensitiveText(IS_PROD ? err.message : err.stack || err);
  console.error(`🚨 [${timestamp}] Server Exception on ${req.method} ${redactSensitiveText(req.url)}:`, safeLog);
  monitor.recordError(err, req.method, req.url, status);

  res.status(status).json({
    success: false,
    error: IS_PROD
      ? 'An unexpected error occurred. Please try again or contact support.'
      : err.message || 'Internal Server Error',
    timestamp,
  });
});

let httpServer: http.Server | null = null;

export const readyPromise = initializeStore()
  .then(
    () =>
      new Promise<void>((resolve) => {
        httpServer = app.listen(PORT, () => {
          console.log(`====================================================`);
          console.log(`⚡ BOOK MY GAME Server running at: http://localhost:${PORT}`);
          console.log(`🩺 Health check endpoint:        http://localhost:${PORT}/api/health`);
          console.log(`🔒 Security Hardening:          Rate Limiting, XSS Sanitization & CSP Active`);
          console.log(`====================================================`);
          resolve();
        });
      })
  )
  .catch((err) => {
    console.error('🚨 [STARTUP ABORTED]', err);
    process.exit(1);
  });

async function handleGracefulShutdown(signal: string) {
  console.log(`Received ${signal}. Closing HTTP server & database connections...`);
  if (httpServer) {
    httpServer.close(async () => {
      await store.close();
      console.log('HTTP server & database pool closed cleanly.');
      process.exit(0);
    });
  } else {
    await store.close();
    process.exit(0);
  }
  setTimeout(() => process.exit(1), 8000).unref();
}

process.on('SIGTERM', () => void handleGracefulShutdown('SIGTERM'));
process.on('SIGINT', () => void handleGracefulShutdown('SIGINT'));

export default app;
