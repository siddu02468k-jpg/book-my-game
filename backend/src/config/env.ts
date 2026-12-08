/**
 * Production runtime configuration validation.
 * Fails startup safely when required secrets or managed database configuration
 * are missing in production rather than continuing in an insecure fallback mode.
 */

export interface RuntimeConfigReport {
  isProduction: boolean;
  hasJwtSecret: boolean;
  hasGoogleClientId: boolean;
  hasDatabaseUrl: boolean;
  hasRazorpayKeys: boolean;
  allowJsonFallback: boolean;
  errors: string[];
  warnings: string[];
}

export function inspectRuntimeConfig(): RuntimeConfigReport {
  const isProduction = process.env.NODE_ENV === 'production';
  const jwtSecret = (process.env.JWT_SECRET || '').trim();
  const googleClientId = (process.env.GOOGLE_CLIENT_ID || process.env.VITE_GOOGLE_CLIENT_ID || '').trim();
  const databaseUrl = (process.env.DATABASE_URL || '').trim();
  const rzpKey = (process.env.RAZORPAY_KEY_ID || '').trim();
  const rzpSecret = (process.env.RAZORPAY_KEY_SECRET || '').trim();
  const allowJsonFallback = process.env.ALLOW_JSON_FALLBACK === 'true';

  const errors: string[] = [];
  const warnings: string[] = [];

  if (isProduction) {
    if (jwtSecret.length < 32) {
      errors.push('JWT_SECRET must be set to a strong secret of at least 32 characters in production.');
    }
    if (!googleClientId) {
      errors.push('GOOGLE_CLIENT_ID must be configured in production for authenticated Google OAuth login.');
    }
    if (!databaseUrl && !allowJsonFallback) {
      errors.push(
        'DATABASE_URL must be configured in production for persistent PostgreSQL storage (or explicitly opt into ALLOW_JSON_FALLBACK=true).'
      );
    }
  } else {
    if (jwtSecret.length < 32) {
      warnings.push('JWT_SECRET missing or < 32 chars; using ephemeral process secret in non-production.');
    }
    if (!databaseUrl) {
      warnings.push('DATABASE_URL not set; running with atomic JSON store in non-production.');
    }
  }

  const hasRazorpayKeys = Boolean(rzpKey && rzpSecret);
  if (!hasRazorpayKeys) {
    warnings.push('RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET not configured; Direct UPI UTR confirmation mode active.');
  }

  return {
    isProduction,
    hasJwtSecret: jwtSecret.length >= 32,
    hasGoogleClientId: Boolean(googleClientId),
    hasDatabaseUrl: Boolean(databaseUrl),
    hasRazorpayKeys,
    allowJsonFallback,
    errors,
    warnings,
  };
}

export function assertSafeProductionConfig(): RuntimeConfigReport {
  const report = inspectRuntimeConfig();
  for (const w of report.warnings) {
    console.warn(`⚠️ [CONFIG] ${w}`);
  }
  if (report.errors.length > 0) {
    for (const err of report.errors) {
      console.error(`🚨 [FATAL CONFIG] ${err}`);
    }
    throw new Error(`Startup aborted due to invalid production configuration: ${report.errors.join(' ')}`);
  }
  return report;
}
