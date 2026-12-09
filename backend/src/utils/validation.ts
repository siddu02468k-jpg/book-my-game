const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

/**
 * Returns current date string (YYYY-MM-DD) and hour (0-23) in IST (Asia/Kolkata).
 */
export function getIstNowParts(referenceMs: number = Date.now()): {
  dateStr: string;
  hour: number;
  minute: number;
  istIsoString: string;
} {
  const shifted = new Date(referenceMs + IST_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const month = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const day = String(shifted.getUTCDate()).padStart(2, '0');
  const hour = shifted.getUTCHours();
  const minute = shifted.getUTCMinutes();
  return {
    dateStr: `${year}-${month}-${day}`,
    hour,
    minute,
    istIsoString: shifted.toISOString(),
  };
}

/**
 * Validates strict YYYY-MM-DD calendar date string (rejects Feb 30, invalid months, etc.).
 */
export function isValidDateString(dateStr: unknown): dateStr is string {
  if (typeof dateStr !== 'string') return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

/**
 * Computes UTC timestamp in ms for a specific IST date + hour.
 */
export function istSlotToEpochMs(dateStr: string, hour: number): number {
  const [y, m, d] = dateStr.split('-').map(Number);
  return Date.UTC(y, m - 1, d, hour, 0, 0) - IST_OFFSET_MS;
}

/**
 * Validates Indian mobile number (10 digits starting 6-9 after optional +91/0).
 */
export function normalizeIndianPhone(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  let digits = raw.replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) {
    digits = digits.slice(2);
  } else if (digits.length === 11 && digits.startsWith('0')) {
    digits = digits.slice(1);
  }
  return /^[6-9]\d{9}$/.test(digits) ? digits : null;
}

/**
 * Validates image/document media URL or base64 data URI (blocks SVG/HTML XSS payloads).
 */
export function isSafeMediaUrl(val: unknown): val is string {
  if (typeof val !== 'string') return false;
  const s = val.trim();
  if (!s || s.length > 5_000_000) return false;
  if (/^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/i.test(s)) {
    return true;
  }
  try {
    const u = new URL(s);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

/**
 * Rounds currency to 2 decimal places cleanly (or integer INR when exact).
 */
export function roundCurrency(value: number): number {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

/**
 * Redacts connection strings, API keys, Bearer tokens, and secrets from log text.
 */
export function redactSensitiveText(input: unknown): string {
  const raw = typeof input === 'string' ? input : String(input || '');
  return raw
    .replace(/postgres(ql)?:\/\/[^@\s]+@/gi, 'postgresql://***:***@')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/\brzp_(test|live)_[A-Za-z0-9]+/gi, 'rzp_$1_[REDACTED]')
    .replace(/(password|secret|token|signature|utr)=([^&\s]+)/gi, '$1=[REDACTED]');
}

/**
 * Masks sensitive KYC/bank identifiers in exported backup snapshots while preserving last 4 characters.
 */
export function maskSensitiveIdentifier(value?: string): string | undefined {
  if (!value) return value;
  const clean = value.trim();
  if (clean.length <= 4) return '****';
  return `${'*'.repeat(clean.length - 4)}${clean.slice(-4)}`;
}

/**
 * Validates and trims a manual refund payout reference / receipt number.
 * Supports UPI UTRs, NEFT refs, cash receipt numbers, etc., while rejecting empty/whitespace/control strings.
 */
export function validateManualRefundReference(
  raw: unknown
): { ok: true; reference: string } | { ok: false; error: string } {
  if (typeof raw !== 'string') {
    return { ok: false, error: 'A valid manual refund reference or receipt number is required.' };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: 'Manual refund reference cannot be empty or whitespace-only.' };
  }
  if (/[\x00-\x1F\x7F]/.test(trimmed)) {
    return { ok: false, error: 'Manual refund reference contains invalid control characters.' };
  }
  if (trimmed.length < 2 || trimmed.length > 120 || !/[A-Za-z0-9]/.test(trimmed)) {
    return {
      ok: false,
      error: 'Manual refund reference must be 2–120 valid characters (e.g., UPI UTR, NEFT ref, or cash receipt).',
    };
  }
  return { ok: true, reference: trimmed };
}

/**
 * Strips internal security hashes before returning Booking objects in API payloads.
 */
export function sanitizeBookingForResponse<T extends { guestAccessTokenHash?: string }>(booking: T): Omit<T, 'guestAccessTokenHash'> {
  const { guestAccessTokenHash: _hash, ...safe } = booking;
  return safe;
}

export function isWeekendIstDate(dateStr: string): boolean {
  const checkDate = new Date(`${dateStr}T12:00:00Z`);
  const dayOfWeek = checkDate.getUTCDay();
  return dayOfWeek === 0 || dayOfWeek === 6;
}

/**
 * Resolves the authoritative hourly rate across Weekday/Weekend and Without/With Lights tiers,
 * preferring resource-specific rates over venue-level fallbacks.
 */
export function resolveSlotHourlyRate(params: {
  venue: {
    pricePerHour: number;
    weekendPricePerHour?: number;
    withLightsPricePerHour?: number;
    weekendWithLightsPricePerHour?: number;
  };
  resource?: {
    pricePerHour: number;
    weekendPricePerHour?: number;
    withLightsPricePerHour?: number;
    weekendWithLightsPricePerHour?: number;
  };
  date: string;
  withLights?: boolean;
}): { hourlyRate: number; isWeekend: boolean; withLights: boolean } {
  const isWeekend = isWeekendIstDate(params.date);
  const withLights = Boolean(params.withLights);
  const r = params.resource;
  const v = params.venue;

  const weekdayNoLights = r?.pricePerHour ?? v.pricePerHour;
  const weekendNoLights = r?.weekendPricePerHour ?? v.weekendPricePerHour ?? weekdayNoLights;
  const weekdayWithLights = r?.withLightsPricePerHour ?? v.withLightsPricePerHour ?? weekdayNoLights;
  const weekendWithLights =
    r?.weekendWithLightsPricePerHour ??
    (r?.withLightsPricePerHour !== undefined ? r.withLightsPricePerHour : v.weekendWithLightsPricePerHour) ??
    v.withLightsPricePerHour ??
    weekendNoLights;

  let hourlyRate = weekdayNoLights;
  if (withLights && isWeekend) hourlyRate = weekendWithLights;
  else if (withLights) hourlyRate = weekdayWithLights;
  else if (isWeekend) hourlyRate = weekendNoLights;

  return { hourlyRate, isWeekend, withLights };
}
