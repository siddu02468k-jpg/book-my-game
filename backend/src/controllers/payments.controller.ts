import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import https from 'https';
import { store } from '../db/store';
import { AuthenticatedRequest } from '../middleware/auth';
import { Booking } from '../types';
import {
  roundCurrency,
  sanitizeBookingForResponse,
  validateManualRefundReference,
} from '../utils/validation';

export function getRazorpayConfig() {
  const keyId = (process.env.RAZORPAY_KEY_ID || '').trim();
  const keySecret = (process.env.RAZORPAY_KEY_SECRET || '').trim();
  const webhookSecret = (process.env.RAZORPAY_WEBHOOK_SECRET || '').trim();
  return {
    keyId,
    keySecret,
    webhookSecret,
    configured: Boolean(keyId && keySecret),
  };
}

/**
 * Verifies ownership cleanly for BOTH authenticated accounts AND guest bookings.
 * Guest bookings require a matching 256-bit bookingAccessToken (never trusts bookingId alone).
 */
function canActOnBooking(req: AuthenticatedRequest, booking: Booking): boolean {
  if (req.userIsAdmin || req.userRole === 'admin') return true;

  if (booking.userId.startsWith('guest_')) {
    if (!booking.guestAccessTokenHash) return false;
    const rawHeader = req.headers['x-booking-access-token'];
    const rawCandidate =
      (typeof rawHeader === 'string' ? rawHeader : undefined) ||
      (typeof req.body?.bookingAccessToken === 'string' ? req.body.bookingAccessToken : undefined);
    if (!rawCandidate || rawCandidate.length < 32) return false;

    const candidateHash = crypto.createHash('sha256').update(rawCandidate.trim()).digest('hex');
    const a = Buffer.from(candidateHash, 'utf8');
    const b = Buffer.from(booking.guestAccessTokenHash, 'utf8');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  return Boolean(req.userId && req.userId === booking.userId);
}

export type RazorpayTransportFn = (
  path: string,
  method: 'GET' | 'POST',
  keyId: string,
  keySecret: string,
  payload?: Record<string, any>
) => Promise<{
  ok: boolean;
  status?: number;
  data?: any;
  error?: string;
  timedOut?: boolean;
  definitiveFailure?: boolean;
}>;

let testRazorpayHandler: RazorpayTransportFn | null = null;

/**
 * Registers a deterministic Razorpay HTTP handler strictly when NODE_ENV === 'test'
 * so integration tests can verify pending, failed, concurrent, and timeout paths without hitting api.razorpay.com.
 */
export function setRazorpayRequestHandlerForTests(handler: RazorpayTransportFn | null): void {
  if (process.env.NODE_ENV !== 'test') {
    throw new Error('Test Razorpay transport override is strictly disallowed outside NODE_ENV=test.');
  }
  testRazorpayHandler = handler;
}

function razorpayRequest(
  path: string,
  method: 'GET' | 'POST',
  keyId: string,
  keySecret: string,
  payload?: Record<string, any>
): Promise<{
  ok: boolean;
  status?: number;
  data?: any;
  error?: string;
  timedOut?: boolean;
  definitiveFailure?: boolean;
}> {
  if (process.env.NODE_ENV === 'test' && testRazorpayHandler) {
    return testRazorpayHandler(path, method, keyId, keySecret, payload);
  }

  return new Promise((resolve) => {
    const auth = Buffer.from(`${keyId}:${keySecret}`).toString('base64');
    const body = payload ? JSON.stringify(payload) : undefined;
    const timeoutMs = Math.max(1000, Number(process.env.RAZORPAY_TIMEOUT_MS || 15000));
    let settled = false;

    const finish = (result: {
      ok: boolean;
      status?: number;
      data?: any;
      error?: string;
      timedOut?: boolean;
      definitiveFailure?: boolean;
    }) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    const req = https.request(
      `https://api.razorpay.com${path}`,
      {
        method,
        headers: {
          Authorization: `Basic ${auth}`,
          ...(body
            ? {
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(body),
              }
            : {}),
        },
      },
      (res) => {
        let raw = '';
        res.on('data', (chunk) => {
          raw += chunk;
        });
        res.on('end', () => {
          try {
            const parsed = JSON.parse(raw);
            if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
              finish({ ok: true, status: res.statusCode, data: parsed });
            } else {
              const status = res.statusCode || 502;
              const isAmbiguous = status === 408 || status === 504;
              const isDefinitive = status >= 400 && status < 500 && status !== 408 && status !== 429;
              finish({
                ok: false,
                status,
                timedOut: isAmbiguous,
                definitiveFailure: isDefinitive,
                error: parsed?.error?.description || 'Razorpay API request failed.',
              });
            }
          } catch {
            finish({
              ok: false,
              status: res.statusCode,
              definitiveFailure: false,
              error: 'Invalid JSON response from Razorpay.',
            });
          }
        });
      }
    );

    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`Razorpay API request timed out after ${timeoutMs}ms`));
      finish({
        ok: false,
        status: 504,
        timedOut: true,
        definitiveFailure: false,
        error: `Razorpay API request timed out after ${timeoutMs}ms`,
      });
    });

    req.on('error', (err: any) => {
      const code = String(err?.code || '');
      const isTimeoutLike =
        code === 'ETIMEDOUT' ||
        code === 'ESOCKETTIMEDOUT' ||
        code === 'ECONNRESET' ||
        code === 'EPIPE' ||
        String(err?.message || '').toLowerCase().includes('timed out');
      const isPreConnectFail = code === 'ENOTFOUND' || code === 'EAI_AGAIN' || code === 'ECONNREFUSED';
      finish({
        ok: false,
        timedOut: isTimeoutLike,
        definitiveFailure: isPreConnectFail,
        error: `Could not reach Razorpay: ${err.message}`,
      });
    });

    if (body) req.write(body);
    req.end();
  });
}

function validateGatewayRefundResponse(
  refundObj: any,
  expectedAmountInr: number,
  expectedPaymentId?: string
): { ok: true; refundId: string; returnedAmountInr: number } | { ok: false; validRefundId?: string; reason: string } {
  const rawId = typeof refundObj?.id === 'string' ? refundObj.id.trim() : '';
  if (!/^rfnd_[A-Za-z0-9_-]{3,}$/i.test(rawId)) {
    return {
      ok: false,
      reason: `Invalid or missing Razorpay refund ID (${refundObj?.id || 'missing'}).`,
    };
  }

  if (
    refundObj?.amount === undefined ||
    refundObj?.amount === null ||
    !Number.isFinite(Number(refundObj.amount))
  ) {
    return {
      ok: false,
      validRefundId: rawId,
      reason: `Razorpay refund ${rawId} omitted or returned non-numeric amount.`,
    };
  }

  const returnedAmountInr = roundCurrency(Number(refundObj.amount) / 100);
  if (returnedAmountInr <= 0 || Math.abs(returnedAmountInr - roundCurrency(expectedAmountInr)) > 0.01) {
    return {
      ok: false,
      validRefundId: rawId,
      reason: `Razorpay refund ${rawId} amount (₹${returnedAmountInr}) does not match reserved amount (₹${roundCurrency(expectedAmountInr)}).`,
    };
  }

  const currency = typeof refundObj?.currency === 'string' ? refundObj.currency.trim().toUpperCase() : '';
  if (currency !== 'INR') {
    return {
      ok: false,
      validRefundId: rawId,
      reason: `Razorpay refund ${rawId} currency (${currency || 'missing'}) does not match INR.`,
    };
  }

  if (refundObj?.payment_id !== undefined && refundObj?.payment_id !== null) {
    const respPaymentId = String(refundObj.payment_id).trim();
    if (!expectedPaymentId || respPaymentId !== expectedPaymentId) {
      return {
        ok: false,
        validRefundId: rawId,
        reason: `Razorpay refund ${rawId} payment_id (${respPaymentId || 'empty'}) does not match booking payment_id (${expectedPaymentId || 'missing'}).`,
      };
    }
  }

  return { ok: true, refundId: rawId, returnedAmountInr };
}

/**
 * Initiates a genuine Razorpay Refund (full or partial) using atomic reservation BEFORE calling Razorpay.
 * Keeps requested, pending, manual_pending, processed, and failed amounts strictly separate and idempotent.
 */
export async function executeCustomerRefund(
  booking: Booking,
  actorId: string,
  requestedRefundAmount?: number,
  targetBookingStatus: Booking['status'] = 'cancelled',
  idempotencyKey?: string,
  cancelSlotOnManual: boolean = false
): Promise<{ ok: boolean; status: number; booking?: Booking | null; error?: string; message?: string }> {
  const reservation = await store.reserveRefundRequest({
    bookingId: booking.id,
    actorId,
    requestedAmount: requestedRefundAmount,
    idempotencyKey,
    targetBookingStatus,
  });

  if (!reservation.ok) {
    return {
      ok: false,
      status: reservation.status,
      booking: reservation.booking,
      error: reservation.error,
    };
  }

  const reqRec = reservation.refundRequest;
  const rzp = getRazorpayConfig();

  // Handle idempotent replay for an existing request with this idempotencyKey
  if (reservation.idempotentReplay) {
    if (reqRec.status === 'processed') {
      return {
        ok: true,
        status: 200,
        booking: reservation.booking,
        message: `Refund ${reqRec.razorpayRefundId || reqRec.requestId} was already processed (idempotent replay).`,
      };
    }
    if (reqRec.status === 'manual_pending') {
      return {
        ok: true,
        status: 202,
        booking: reservation.booking,
        message: `Manual refund request ${reqRec.requestId} is pending payout confirmation (idempotent replay).`,
      };
    }
    if (reqRec.status === 'pending' || reqRec.status === 'reserved') {
      return {
        ok: true,
        status: 202,
        booking: reservation.booking,
        message: `Refund request ${reqRec.requestId} is already pending provider confirmation (idempotent replay).`,
      };
    }
    if (reqRec.status === 'failed') {
      return {
        ok: false,
        status: 502,
        booking: reservation.booking,
        error: reqRec.error || 'Previous refund attempt for this idempotency key failed. Submit a new refund request.',
      };
    }

    // status === 'timeout_unknown': attempt read-only lookup; NEVER blindly re-issue POST /refund!
    if (reqRec.status === 'timeout_unknown' && reservation.booking.razorpayPaymentId && rzp.configured) {
      const lookup = await razorpayRequest(
        `/v1/payments/${encodeURIComponent(reservation.booking.razorpayPaymentId)}/refunds?count=25`,
        'GET',
        rzp.keyId,
        rzp.keySecret
      );
      if (lookup.ok && Array.isArray(lookup.data?.items)) {
        const matched = lookup.data.items.find((item: any) => item?.notes?.refundRequestId === reqRec.requestId);
        if (matched) {
          const check = validateGatewayRefundResponse(matched, reqRec.amount, reservation.booking.razorpayPaymentId);
          if (!check.ok) {
            const held = await store.finalizeRefundRequest({
              bookingId: booking.id,
              requestId: reqRec.requestId,
              razorpayRefundId: check.validRefundId,
              outcome: 'discrepancy_held',
              actorId,
              resolutionNote: check.reason,
            });
            return {
              ok: false,
              status: 502,
              booking: held,
              error: check.reason,
            };
          }
          const matchedStatus = String(matched.status || '').toLowerCase();
          if (matchedStatus === 'processed') {
            const reconciled = await store.finalizeRefundRequest({
              bookingId: booking.id,
              requestId: reqRec.requestId,
              razorpayRefundId: check.refundId,
              confirmedAmount: check.returnedAmountInr,
              outcome: 'processed',
              actorId,
              targetBookingStatus,
            });
            return {
              ok: true,
              status: 200,
              booking: reconciled,
              message: `Reconciled timed-out refund ${check.refundId} as processed.`,
            };
          }
          if (matchedStatus === 'failed') {
            const reconciled = await store.finalizeRefundRequest({
              bookingId: booking.id,
              requestId: reqRec.requestId,
              razorpayRefundId: check.refundId,
              outcome: 'failed',
              actorId,
              error: matched?.error_description || 'Razorpay reported timed-out refund failed.',
            });
            return {
              ok: false,
              status: 502,
              booking: reconciled,
              error: 'Reconciled timed-out refund request as failed; reservation released.',
            };
          }
          const reconciled = await store.finalizeRefundRequest({
            bookingId: booking.id,
            requestId: reqRec.requestId,
            razorpayRefundId: check.refundId,
            outcome: 'pending',
            actorId,
          });
          return {
            ok: true,
            status: 202,
            booking: reconciled,
            message: `Reconciled timed-out refund ${check.refundId} (status: ${matchedStatus || 'pending'}).`,
          };
        }
      }
    }

    return {
      ok: false,
      status: 504,
      booking: reservation.booking,
      error: `Refund request ${reqRec.requestId} previously timed out; reservation held to prevent duplicate refund.`,
    };
  }

  const reservedBooking = reservation.booking;
  const refundAmount = reqRec.amount;

  // ALL non-automated refund paths (UPI, pay_at_venue cash, or Razorpay without live credentials/paymentId)
  // enter 'manual_pending' ('manual_refund_required') and NEVER update refundAmount or reverse commission until confirmed!
  if (reservedBooking.paymentMethod !== 'razorpay' || !reservedBooking.razorpayPaymentId || !rzp.configured) {
    const manualPending = await store.finalizeRefundRequest({
      bookingId: reservedBooking.id,
      requestId: reqRec.requestId,
      outcome: 'manual_required',
      actorId,
      targetBookingStatus: cancelSlotOnManual ? 'cancelled' : undefined,
    });
    return {
      ok: true,
      status: 202,
      booking: manualPending,
      message:
        reservedBooking.paymentMethod === 'razorpay' && !rzp.configured
          ? `Razorpay credentials unset; refund request (₹${refundAmount}) marked manual_refund_required pending authorized payout confirmation.`
          : `Manual refund request (${reqRec.requestId}, ₹${refundAmount}) recorded as manual_refund_required. Commission & confirmed totals remain unchanged until payout is confirmed.`,
    };
  }

  const amountPaise = Math.round(refundAmount * 100);
  const refundRes = await razorpayRequest(
    `/v1/payments/${encodeURIComponent(reservedBooking.razorpayPaymentId)}/refund`,
    'POST',
    rzp.keyId,
    rzp.keySecret,
    {
      amount: amountPaise,
      speed: 'normal',
      notes: {
        bookingId: reservedBooking.id,
        bookingRef: reservedBooking.bookingRef,
        refundRequestId: reqRec.requestId,
        idempotencyKey: reqRec.idempotencyKey || reqRec.requestId,
        partial: String(!reservation.isFullRefundAfterApply),
        reason: 'Booking cancelled / refunded by Book My Game',
      },
    }
  );

  // Network timeout or ambiguous failure -> HOLD reservation & NEVER release or auto-retry POST /refund
  if (!refundRes.ok && (refundRes.timedOut || refundRes.definitiveFailure === false)) {
    const timeoutUpdated = await store.finalizeRefundRequest({
      bookingId: reservedBooking.id,
      requestId: reqRec.requestId,
      outcome: 'timeout_unknown',
      actorId,
      error: refundRes.error,
    });
    return {
      ok: false,
      status: 504,
      booking: timeoutUpdated,
      error: refundRes.error || 'Network timeout calling Razorpay; refund reservation held pending reconciliation.',
    };
  }

  if (!refundRes.ok || !refundRes.data) {
    const failedUpdated = await store.finalizeRefundRequest({
      bookingId: reservedBooking.id,
      requestId: reqRec.requestId,
      outcome: 'failed',
      actorId,
      error: refundRes.error || 'Razorpay refund API declined or failed.',
    });
    return {
      ok: false,
      status: 502,
      booking: failedUpdated,
      error: refundRes.error || 'Razorpay refund API declined or failed.',
    };
  }

  const rzpRefundStatus = String(refundRes.data.status || '').toLowerCase();

  if (rzpRefundStatus === 'failed') {
    const maybeValidId =
      typeof refundRes.data?.id === 'string' && /^rfnd_[A-Za-z0-9_-]{3,}$/i.test(refundRes.data.id.trim())
        ? refundRes.data.id.trim()
        : undefined;
    const failedUpdated = await store.finalizeRefundRequest({
      bookingId: reservedBooking.id,
      requestId: reqRec.requestId,
      razorpayRefundId: maybeValidId,
      outcome: 'failed',
      actorId,
      error: 'Razorpay returned failed refund status.',
    });
    return {
      ok: false,
      status: 502,
      booking: failedUpdated,
      error: 'Razorpay returned failed refund status.',
    };
  }

  // Validate immediate Razorpay response identity, refund ID, INR currency & amount BEFORE accepting pending or processed!
  const gatewayCheck = validateGatewayRefundResponse(refundRes.data, refundAmount, reservedBooking.razorpayPaymentId);
  if (!gatewayCheck.ok) {
    const heldUpdated = await store.finalizeRefundRequest({
      bookingId: reservedBooking.id,
      requestId: reqRec.requestId,
      razorpayRefundId: gatewayCheck.validRefundId,
      outcome: 'discrepancy_held',
      actorId,
      resolutionNote: gatewayCheck.reason,
    });
    return {
      ok: false,
      status: 502,
      booking: heldUpdated,
      error: `Razorpay refund response discrepancy flagged for admin review: ${gatewayCheck.reason}`,
    };
  }

  // Pending / created -> preserve reservation ONLY in pendingRefundAmount; do NOT touch refundAmount or commission!
  if (rzpRefundStatus !== 'processed') {
    const pendingUpdated = await store.finalizeRefundRequest({
      bookingId: reservedBooking.id,
      requestId: reqRec.requestId,
      razorpayRefundId: gatewayCheck.refundId,
      outcome: 'pending',
      actorId,
    });
    return {
      ok: true,
      status: 202,
      booking: pendingUpdated,
      message: `Razorpay refund initiated (${gatewayCheck.refundId}, status: ${rzpRefundStatus || 'pending'}). Awaiting provider webhook confirmation.`,
    };
  }

  // Confirmed processed immediately by Razorpay (all response fields validated)
  const processedUpdated = await store.finalizeRefundRequest({
    bookingId: reservedBooking.id,
    requestId: reqRec.requestId,
    razorpayRefundId: gatewayCheck.refundId,
    confirmedAmount: gatewayCheck.returnedAmountInr,
    outcome: 'processed',
    actorId,
    targetBookingStatus,
  });

  return {
    ok: true,
    status: 200,
    booking: processedUpdated,
    message: `Razorpay ${reservation.isFullRefundAfterApply ? 'full' : 'partial'} refund processed (${gatewayCheck.refundId}) and proportional 5% commission reversed.`,
  };
}

/** Public payment capabilities config (never exposes secrets) */
export const getPaymentConfig = (_req: Request, res: Response): void => {
  const rzp = getRazorpayConfig();
  res.json({
    success: true,
    razorpayKeyId: rzp.configured ? rzp.keyId : '',
    razorpayConfigured: rzp.configured,
    directUpiAvailable: true,
    defaultUpiId: process.env.PLATFORM_UPI_ID || process.env.DEFAULT_UPI_ID || 'bookmygame@upi',
  });
};

export const createPaymentOrder = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { bookingId } = req.body;
    if (!bookingId) {
      res.status(400).json({ success: false, error: 'bookingId is required.' });
      return;
    }

    await store.expireStaleHolds();
    const booking = await store.getBookingById(String(bookingId));
    if (!booking) {
      res.status(404).json({ success: false, error: 'Booking not found.' });
      return;
    }

    if (!canActOnBooking(req, booking)) {
      res.status(403).json({ success: false, error: 'Unauthorized to access or pay for this booking.' });
      return;
    }

    if (booking.status === 'cancelled' || booking.status === 'expired') {
      res.status(400).json({ success: false, error: `Cannot pay for a ${booking.status} booking.` });
      return;
    }

    if (booking.paymentStatus === 'paid') {
      res.status(409).json({ success: false, error: 'This booking has already been paid.' });
      return;
    }

    const venue = await store.getVenueById(booking.venueId);
    const venueUpi = booking.venueOwnerUpiId || venue?.ownerUpiId || 'bookmygame@upi';
    const rzp = getRazorpayConfig();

    if (rzp.configured) {
      const amountPaise = Math.round(booking.amount * 100);
      const result = await razorpayRequest('/v1/orders', 'POST', rzp.keyId, rzp.keySecret, {
        amount: amountPaise,
        currency: 'INR',
        receipt: booking.bookingRef,
        notes: { bookingId: booking.id, venueId: booking.venueId },
      });

      if (!result.ok || !result.data?.id) {
        res.status(502).json({ success: false, error: result.error || 'Razorpay order creation failed.' });
        return;
      }

      booking.razorpayOrderId = result.data.id;
      booking.razorpayOrderAmountPaise = amountPaise;
      booking.razorpayCurrency = 'INR';
      booking.paymentMethod = 'razorpay';
      await store.saveBookingUpdates(booking);

      res.json({
        success: true,
        mode: 'razorpay',
        data: {
          orderId: result.data.id,
          amount: booking.amount,
          amountPaise,
          currency: 'INR',
          razorpayKeyId: rzp.keyId,
          bookingRef: booking.bookingRef,
        },
      });
      return;
    }

    res.json({
      success: true,
      mode: 'direct_upi',
      message: 'Direct UPI QR ready. Submit your real 12-digit UPI UTR reference after payment for owner confirmation.',
      data: {
        bookingId: booking.id,
        bookingRef: booking.bookingRef,
        amount: booking.amount,
        currency: 'INR',
        upiId: venueUpi,
        upiQrPayload: `upi://pay?pa=${encodeURIComponent(venueUpi)}&pn=${encodeURIComponent(booking.venueName)}&am=${booking.amount.toFixed(2)}&cu=INR&tn=${encodeURIComponent('Booking ' + booking.bookingRef)}`,
        paymentMethod: 'upi',
      },
    });
  } catch (err) {
    next(err);
  }
};

export const verifyRazorpayPayment = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const {
      bookingId,
      razorpay_order_id,
      razorpay_payment_id,
      razorpay_signature,
      amount: submittedAmount,
      amountPaise: submittedAmountPaise,
      currency: submittedCurrency,
    } = req.body || {};

    const rzp = getRazorpayConfig();
    if (!rzp.configured) {
      res.status(503).json({
        success: false,
        error: 'Razorpay credentials are not configured. Use Direct UPI UTR submission for manual owner verification.',
      });
      return;
    }

    if (!bookingId || !razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
      res.status(400).json({
        success: false,
        error: 'Missing Razorpay verification fields (bookingId, razorpay_order_id, razorpay_payment_id, razorpay_signature).',
      });
      return;
    }

    await store.expireStaleHolds();
    const booking = await store.getBookingById(String(bookingId));
    if (!booking) {
      res.status(404).json({ success: false, error: 'Booking not found.' });
      return;
    }

    if (!canActOnBooking(req, booking)) {
      res.status(403).json({ success: false, error: 'Unauthorized.' });
      return;
    }

    if (booking.paymentStatus === 'paid') {
      res.status(409).json({ success: false, error: 'Duplicate payment rejected: booking is already paid.' });
      return;
    }

    if (booking.status === 'cancelled' || booking.status === 'expired') {
      res.status(400).json({
        success: false,
        error: `Booking hold is ${booking.status}. Cannot verify payment for expired or cancelled slot.`,
      });
      return;
    }

    // Strictly require stored Razorpay order ID on booking and exact match
    if (!booking.razorpayOrderId) {
      res.status(400).json({
        success: false,
        error: 'No payment order is associated with this booking. Create an order first.',
      });
      return;
    }
    if (booking.razorpayOrderId !== String(razorpay_order_id)) {
      res.status(400).json({ success: false, error: 'Order ID mismatch for this booking.' });
      return;
    }

    const expectedPaise = Math.round(booking.amount * 100);
    if (booking.razorpayOrderAmountPaise !== undefined && booking.razorpayOrderAmountPaise !== expectedPaise) {
      res.status(400).json({ success: false, error: 'Order amount mismatch against booking total.' });
      return;
    }
    if (submittedAmountPaise !== undefined && Number(submittedAmountPaise) !== expectedPaise) {
      res.status(400).json({ success: false, error: 'Payment amount mismatch against booking total.' });
      return;
    }
    if (submittedAmount !== undefined && Math.round(Number(submittedAmount) * 100) !== expectedPaise) {
      res.status(400).json({ success: false, error: 'Payment amount mismatch against booking total.' });
      return;
    }
    const storedCurrency = (booking.razorpayCurrency || 'INR').toUpperCase();
    if (storedCurrency !== 'INR' || (submittedCurrency && String(submittedCurrency).toUpperCase() !== 'INR')) {
      res.status(400).json({ success: false, error: 'Invalid payment currency (expected INR).' });
      return;
    }

    const expectedSig = crypto
      .createHmac('sha256', rzp.keySecret)
      .update(`${razorpay_order_id}|${razorpay_payment_id}`)
      .digest('hex');

    const sigBuf = Buffer.from(String(razorpay_signature), 'utf8');
    const expectedBuf = Buffer.from(expectedSig, 'utf8');
    if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
      res.status(400).json({
        success: false,
        error: 'Invalid Razorpay payment signature. Payment not confirmed.',
      });
      return;
    }

    // In non-test mode, independently confirm payment amount, currency, order_id & status with Razorpay API
    if (process.env.NODE_ENV !== 'test') {
      const providerCheck = await razorpayRequest(
        `/v1/payments/${encodeURIComponent(String(razorpay_payment_id))}`,
        'GET',
        rzp.keyId,
        rzp.keySecret
      );
      if (!providerCheck.ok || !providerCheck.data) {
        res.status(502).json({
          success: false,
          error: providerCheck.error || 'Could not independently verify payment with Razorpay.',
        });
        return;
      }
      const p = providerCheck.data;
      if (
        p.order_id !== booking.razorpayOrderId ||
        Number(p.amount) !== expectedPaise ||
        String(p.currency || '').toUpperCase() !== 'INR' ||
        (p.status !== 'captured' && p.status !== 'authorized')
      ) {
        res.status(400).json({
          success: false,
          error: 'Razorpay payment details (amount, currency, order, or status) do not match this booking.',
        });
        return;
      }
    }

    booking.razorpayPaymentId = String(razorpay_payment_id);
    booking.paymentMethod = 'razorpay';
    booking.notes = `Verified Razorpay Payment ID: ${razorpay_payment_id}`;
    await store.saveBookingUpdates(booking);

    const updated = await store.updateBookingStatus(
      booking.id,
      'confirmed',
      'paid',
      req.userId || booking.userId
    );
    res.json({
      success: true,
      message: 'Payment signature verified and slot confirmed!',
      data: updated ? sanitizeBookingForResponse(updated) : updated,
    });
  } catch (err) {
    next(err);
  }
};

export const submitDirectUpiUtr = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { bookingId, utrNumber } = req.body || {};

    if (!bookingId || !utrNumber) {
      res.status(400).json({
        success: false,
        error: 'bookingId and your UPI UTR / Transaction Reference ID are required.',
      });
      return;
    }

    const cleanUtr = String(utrNumber).trim().toUpperCase();
    if (!/^[A-Z0-9]{8,30}$/.test(cleanUtr)) {
      res.status(400).json({
        success: false,
        error: 'Invalid UPI UTR / Reference format (must be 8–30 alphanumeric characters, e.g. 12-digit UTR).',
      });
      return;
    }

    await store.expireStaleHolds();
    const booking = await store.getBookingById(String(bookingId));
    if (!booking) {
      res.status(404).json({ success: false, error: 'Booking not found.' });
      return;
    }

    if (!canActOnBooking(req, booking)) {
      res.status(403).json({ success: false, error: 'Unauthorized.' });
      return;
    }

    if (booking.status === 'cancelled' || booking.status === 'expired') {
      res.status(400).json({ success: false, error: `Cannot submit payment for ${booking.status} booking.` });
      return;
    }

    if (booking.paymentStatus === 'paid') {
      res.status(409).json({ success: false, error: 'Booking is already paid.' });
      return;
    }

    if (await store.isUtrAlreadyUsed(cleanUtr, booking.id)) {
      res.status(409).json({
        success: false,
        error: `UPI Reference "${cleanUtr}" was already submitted on another booking.`,
      });
      return;
    }

    booking.paymentMethod = 'upi';
    booking.utrReference = cleanUtr;
    booking.notes = `Direct UPI UTR ${cleanUtr} submitted by player — pending owner verification.`;
    await store.saveBookingUpdates(booking);

    const updated = await store.updateBookingStatus(
      booking.id,
      'confirmed',
      'pending_verification',
      req.userId || booking.userId
    );

    res.json({
      success: true,
      message: `UTR ${cleanUtr} recorded! Your slot is confirmed and pending turf owner UPI verification.`,
      data: updated ? sanitizeBookingForResponse(updated) : updated,
    });
  } catch (err) {
    next(err);
  }
};

async function handleConfirmManualRefundInternal(req: AuthenticatedRequest, res: Response): Promise<void> {
  if (!req.userId) {
    res.status(401).json({ success: false, error: 'Authentication required.' });
    return;
  }

  const { bookingId, requestId, amount, reference } = req.body || {};
  if (!bookingId) {
    res.status(400).json({ success: false, error: 'bookingId is required.' });
    return;
  }

  const booking = await store.getBookingById(String(bookingId));
  if (!booking) {
    res.status(404).json({ success: false, error: 'Booking not found.' });
    return;
  }

  const venue = await store.getVenueById(booking.venueId);
  const isAdmin = Boolean(req.userIsAdmin || req.userRole === 'admin');
  const isFacilityOwner = Boolean(venue && venue.ownerId === req.userId);
  if (!isAdmin && !isFacilityOwner) {
    res.status(403).json({
      success: false,
      error: 'Unauthorized: only an administrator or the booking venue owner may confirm a manual refund.',
    });
    return;
  }

  const refCheck = validateManualRefundReference(reference);
  if (!refCheck.ok) {
    res.status(400).json({ success: false, error: refCheck.error });
    return;
  }

  const parsedAmt = amount !== undefined && amount !== null && amount !== '' ? Number(amount) : undefined;
  const result = await store.confirmManualRefund({
    bookingId: booking.id,
    actorId: req.userId,
    requestId: typeof requestId === 'string' && requestId.trim() ? requestId.trim() : undefined,
    amount: parsedAmt,
    reference: refCheck.reference,
    targetBookingStatus: 'cancelled',
  });

  if (!result.ok) {
    res.status(result.status).json({
      success: false,
      error: result.error,
      data: result.booking ? sanitizeBookingForResponse(result.booking) : result.booking,
    });
    return;
  }

  res.status(result.status).json({
    success: true,
    message: result.message,
    confirmedRequest: result.confirmedRequest,
    auditRecord: result.auditRecord,
    data: sanitizeBookingForResponse(result.booking),
  });
}

export const confirmManualRefund = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    await handleConfirmManualRefundInternal(req, res);
  } catch (err) {
    next(err);
  }
};

export const getManualRefundAudits = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.userId) {
      res.status(401).json({ success: false, error: 'Authentication required.' });
      return;
    }

    const bookingIdParam = typeof req.query.bookingId === 'string' ? req.query.bookingId.trim() : undefined;
    const isAdmin = Boolean(req.userIsAdmin || req.userRole === 'admin');

    if (bookingIdParam) {
      const booking = await store.getBookingById(bookingIdParam);
      if (!booking) {
        res.status(404).json({ success: false, error: 'Booking not found.' });
        return;
      }
      const venue = await store.getVenueById(booking.venueId);
      if (!isAdmin && (!venue || venue.ownerId !== req.userId)) {
        res.status(403).json({ success: false, error: 'Unauthorized to view manual refund audits for this booking.' });
        return;
      }
      const audits = await store.getManualRefundAudits({ bookingId: bookingIdParam });
      res.json({ success: true, count: audits.length, data: audits });
      return;
    }

    if (isAdmin) {
      const audits = await store.getManualRefundAudits();
      res.json({ success: true, count: audits.length, data: audits });
      return;
    }

    const ownerBookings = await store.getOwnerBookings(req.userId);
    const ownedBookingIds = new Set(ownerBookings.map((b) => b.id));
    const allAudits = await store.getManualRefundAudits();
    const filtered = allAudits.filter((a) => ownedBookingIds.has(a.bookingId));
    res.json({ success: true, count: filtered.length, data: filtered });
  } catch (err) {
    next(err);
  }
};

export const refundBookingPayment = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.userId) {
      res.status(401).json({ success: false, error: 'Authentication required.' });
      return;
    }

    const { bookingId, amount, confirmManualUpiRefund } = req.body || {};
    if (!bookingId) {
      res.status(400).json({ success: false, error: 'bookingId is required.' });
      return;
    }

    if (confirmManualUpiRefund) {
      await handleConfirmManualRefundInternal(req, res);
      return;
    }

    const booking = await store.getBookingById(String(bookingId));
    if (!booking) {
      res.status(404).json({ success: false, error: 'Booking not found.' });
      return;
    }

    const venue = await store.getVenueById(booking.venueId);
    const isAdmin = Boolean(req.userIsAdmin || req.userRole === 'admin');
    const isFacilityOwner = Boolean(venue && venue.ownerId === req.userId);
    if (!isAdmin && !isFacilityOwner) {
      res.status(403).json({ success: false, error: 'Unauthorized to refund this booking.' });
      return;
    }

    const requestedAmt = amount !== undefined && amount !== null && amount !== '' ? Number(amount) : undefined;
    const headerIdem = typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'] : undefined;
    const bodyIdem = typeof req.body?.idempotencyKey === 'string' ? req.body.idempotencyKey : undefined;
    const idempotencyKey = (headerIdem || bodyIdem || '').trim() || undefined;

    const result = await executeCustomerRefund(booking, req.userId, requestedAmt, 'cancelled', idempotencyKey, false);
    if (!result.ok) {
      res.status(result.status).json({
        success: false,
        error: result.error,
        data: result.booking ? sanitizeBookingForResponse(result.booking) : result.booking,
      });
      return;
    }

    res.status(result.status).json({
      success: true,
      message: result.message,
      data: result.booking ? sanitizeBookingForResponse(result.booking) : result.booking,
    });
  } catch (err) {
    next(err);
  }
};

export const handleRazorpayWebhook = async (
  req: Request & { rawBody?: Buffer },
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { webhookSecret } = getRazorpayConfig();
    if (!webhookSecret) {
      res.status(503).json({ success: false, error: 'Webhook secret not configured.' });
      return;
    }

    const signature = req.headers['x-razorpay-signature'] as string | undefined;
    if (!signature || !req.rawBody) {
      res.status(400).json({ success: false, error: 'Missing webhook signature or raw payload.' });
      return;
    }

    const expected = crypto.createHmac('sha256', webhookSecret).update(req.rawBody).digest('hex');
    const sigBuf = Buffer.from(signature, 'utf8');
    const expBuf = Buffer.from(expected, 'utf8');
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      res.status(400).json({ success: false, error: 'Invalid Razorpay webhook signature.' });
      return;
    }

    const paymentEntity = req.body?.payload?.payment?.entity;
    const refundEntity = req.body?.payload?.refund?.entity;
    const eventType = String(req.body?.event || '');
    const eventId =
      (req.headers['x-razorpay-event-id'] as string) ||
      `${eventType}_${refundEntity?.id || paymentEntity?.id || crypto.createHash('sha256').update(req.rawBody).digest('hex')}`;

    let outcomeStatus = 'processed';

    const claimResult = await store.claimAndProcessWebhook(eventId, async (tx) => {
      await tx.expireStaleHolds();

      const orderId = paymentEntity?.order_id || refundEntity?.order_id;
      const paymentIdForLookup = refundEntity?.payment_id || paymentEntity?.id;
      const bookingIdNote = paymentEntity?.notes?.bookingId || refundEntity?.notes?.bookingId;

      const booking =
        (bookingIdNote ? await tx.getBookingById(String(bookingIdNote)) : undefined) ||
        (orderId ? await tx.findBookingByRazorpayOrderId(String(orderId)) : undefined) ||
        (paymentIdForLookup ? await tx.findBookingByRazorpayPaymentId(String(paymentIdForLookup)) : undefined);

      if (!booking) {
        outcomeStatus = 'ignored_unknown_booking';
        return;
      }

      if (eventType === 'payment.captured') {
        const capturedPaise = paymentEntity?.amount !== undefined ? Number(paymentEntity.amount) : undefined;
        const capturedCurrency = paymentEntity?.currency ? String(paymentEntity.currency).toUpperCase() : 'INR';
        const expectedPaise = Math.round(booking.amount * 100);

        if (
          (booking.razorpayOrderId && paymentEntity?.order_id && booking.razorpayOrderId !== paymentEntity.order_id) ||
          (capturedPaise !== undefined && capturedPaise !== expectedPaise) ||
          capturedCurrency !== 'INR'
        ) {
          booking.razorpayPaymentId = paymentEntity?.id || booking.razorpayPaymentId;
          booking.requiresAdminResolution = true;
          booking.resolutionNote = 'Captured payment order/amount/currency mismatched expected booking total.';
          await tx.saveBookingUpdates(booking);
          outcomeStatus = 'flagged_amount_or_order_mismatch';
          return;
        }

        if (booking.paymentStatus === 'refunded') {
          outcomeStatus = 'ignored_already_refunded';
          return;
        }

        if (booking.paymentStatus === 'paid') {
          outcomeStatus = 'ignored_already_paid';
          return;
        }

        // Never blindly confirm cancelled or expired bookings (or double-book slots)
        const holdExpired = Boolean(booking.holdExpiresAt && Date.now() > Date.parse(booking.holdExpiresAt));
        if (booking.status === 'cancelled' || booking.status === 'expired' || holdExpired) {
          booking.status = booking.status === 'pending_payment' && holdExpired ? 'expired' : booking.status;
          booking.razorpayPaymentId = paymentEntity?.id || booking.razorpayPaymentId;
          booking.paymentMethod = 'razorpay';
          booking.refundStatus = 'manual_refund_required';
          booking.requiresAdminResolution = true;
          booking.resolutionNote =
            'Captured payment arrived after booking expired or was cancelled. Slot NOT confirmed to prevent double booking; flagged for refund/admin resolution.';
          await tx.saveBookingUpdates(booking);
          outcomeStatus = 'flagged_late_capture_for_refund';
          return;
        }

        if (await tx.hasBlockingOverlap(booking)) {
          booking.razorpayPaymentId = paymentEntity?.id || booking.razorpayPaymentId;
          booking.paymentMethod = 'razorpay';
          booking.refundStatus = 'manual_refund_required';
          booking.requiresAdminResolution = true;
          booking.resolutionNote = 'Slot already claimed by another active reservation; captured payment flagged for refund.';
          await tx.saveBookingUpdates(booking);
          outcomeStatus = 'flagged_overlap_for_refund';
          return;
        }

        booking.paymentMethod = 'razorpay';
        booking.razorpayPaymentId = paymentEntity?.id || booking.razorpayPaymentId;
        await tx.saveBookingUpdates(booking);
        await tx.updateBookingStatus(booking.id, 'confirmed', 'paid', 'razorpay_webhook');
        return;
      }

      if (eventType === 'payment.failed') {
        // Delayed failure must never overwrite previously confirmed/paid/refunded booking
        if (
          booking.paymentStatus === 'paid' ||
          booking.paymentStatus === 'refunded' ||
          booking.status === 'confirmed' ||
          booking.status === 'completed'
        ) {
          outcomeStatus = 'ignored_stale_failure';
          return;
        }
        await tx.updateBookingStatus(booking.id, 'cancelled', 'failed', 'razorpay_webhook');
        return;
      }

      if (eventType === 'refund.processed') {
        const refundId = refundEntity?.id ? String(refundEntity.id) : undefined;
        const refundRequestIdNote = refundEntity?.notes?.refundRequestId
          ? String(refundEntity.notes.refundRequestId)
          : undefined;
        const webhookPaymentId = refundEntity?.payment_id ? String(refundEntity.payment_id) : undefined;

        // Validate identity: refundEntity.payment_id MUST match booking's stored razorpayPaymentId
        if (!webhookPaymentId || !booking.razorpayPaymentId || webhookPaymentId !== booking.razorpayPaymentId) {
          booking.requiresAdminResolution = true;
          booking.resolutionNote = `Refund webhook payment_id (${webhookPaymentId || 'missing'}) does not match booking payment_id (${booking.razorpayPaymentId || 'missing'}).`;
          await tx.saveBookingUpdates(booking);
          outcomeStatus = 'flagged_refund_payment_mismatch';
          return;
        }

        if (booking.paymentStatus !== 'paid' && booking.paymentStatus !== 'refunded') {
          outcomeStatus = 'ignored_unpaid_refund';
          return;
        }

        if (refundId && booking.processedRefundIds?.includes(refundId)) {
          outcomeStatus = 'ignored_duplicate_refund_id';
          return;
        }

        const existingRequests = booking.refundRequests || [];
        const alreadyProcessedMatch = existingRequests.find(
          (r) =>
            r.status === 'processed' &&
            ((refundRequestIdNote && r.requestId === refundRequestIdNote) ||
              (refundId && r.razorpayRefundId === refundId))
        );
        if (alreadyProcessedMatch) {
          outcomeStatus = 'ignored_duplicate_refund_id';
          return;
        }

        const refundCurrency = refundEntity?.currency ? String(refundEntity.currency).toUpperCase() : '';
        if (refundCurrency !== 'INR') {
          booking.requiresAdminResolution = true;
          booking.resolutionNote = `Refund currency mismatch (${refundCurrency || 'missing'}).`;
          await tx.saveBookingUpdates(booking);
          outcomeStatus = 'flagged_refund_currency_mismatch';
          return;
        }

        if (refundEntity?.amount === undefined || refundEntity?.amount === null) {
          booking.requiresAdminResolution = true;
          booking.resolutionNote = 'Refund webhook contained missing refund amount.';
          await tx.saveBookingUpdates(booking);
          outcomeStatus = 'flagged_invalid_refund_amount';
          return;
        }

        const rawDelta = roundCurrency(Number(refundEntity.amount) / 100);
        if (!Number.isFinite(rawDelta) || rawDelta <= 0) {
          booking.requiresAdminResolution = true;
          booking.resolutionNote = `Refund webhook contained invalid/non-positive amount (${refundEntity.amount}).`;
          await tx.saveBookingUpdates(booking);
          outcomeStatus = 'flagged_invalid_refund_amount';
          return;
        }

        // Locate matching pending/reserved/timeout_unknown request (if initiated by our API)
        const matchedReq = existingRequests.find(
          (r) =>
            (r.status === 'reserved' || r.status === 'pending' || r.status === 'timeout_unknown') &&
            ((refundRequestIdNote && r.requestId === refundRequestIdNote) ||
              (refundId && r.razorpayRefundId === refundId))
        );

        if (matchedReq && Math.abs(rawDelta - matchedReq.amount) > 0.01) {
          booking.requiresAdminResolution = true;
          booking.resolutionNote = `Confirmed refund webhook amount (₹${rawDelta}) does not match reserved refund request ${matchedReq.requestId} (₹${matchedReq.amount}).`;
          await tx.saveBookingUpdates(booking);
          outcomeStatus = 'flagged_refund_amount_mismatch';
          return;
        }

        const alreadyRefunded = roundCurrency(booking.refundAmount || 0);
        const otherActivePending = roundCurrency(
          existingRequests
            .filter(
              (r) =>
                r !== matchedReq &&
                (r.status === 'reserved' || r.status === 'pending' || r.status === 'timeout_unknown')
            )
            .reduce((sum, r) => sum + Number(r.amount || 0), 0)
        );
        const remainingAllowed = roundCurrency(Math.max(0, booking.amount - alreadyRefunded - otherActivePending));

        if (rawDelta > remainingAllowed + 0.01) {
          // Never silently cap unexpected over-refund amounts: flag for administrator investigation
          booking.requiresAdminResolution = true;
          booking.resolutionNote = `Refund webhook amount (₹${rawDelta}) exceeds remaining refundable balance (₹${remainingAllowed}).`;
          await tx.saveBookingUpdates(booking);
          outcomeStatus = 'flagged_refund_amount_exceeds_balance';
          return;
        }

        const finalized = await tx.finalizeRefundRequest({
          bookingId: booking.id,
          requestId: matchedReq?.requestId,
          refundRequestIdNote,
          razorpayRefundId: refundId,
          confirmedAmount: rawDelta,
          outcome: 'processed',
          actorId: 'razorpay_webhook',
          targetBookingStatus: 'cancelled',
        });

        outcomeStatus = finalized && finalized.paymentStatus === 'refunded' ? 'refunded_full' : 'refunded_partial';
        return;
      }

      if (eventType === 'refund.failed') {
        const refundId = refundEntity?.id ? String(refundEntity.id) : undefined;
        const refundRequestIdNote = refundEntity?.notes?.refundRequestId
          ? String(refundEntity.notes.refundRequestId)
          : undefined;
        const webhookPaymentId = refundEntity?.payment_id ? String(refundEntity.payment_id) : undefined;

        if (booking.paymentStatus === 'refunded' || booking.refundStatus === 'refunded') {
          outcomeStatus = 'ignored_stale_refund_failure';
          return;
        }

        if (webhookPaymentId && booking.razorpayPaymentId && webhookPaymentId !== booking.razorpayPaymentId) {
          booking.requiresAdminResolution = true;
          booking.resolutionNote = `Failed refund webhook payment_id (${webhookPaymentId}) does not match booking payment_id (${booking.razorpayPaymentId}).`;
          await tx.saveBookingUpdates(booking);
          outcomeStatus = 'flagged_refund_payment_mismatch';
          return;
        }

        await tx.finalizeRefundRequest({
          bookingId: booking.id,
          refundRequestIdNote,
          razorpayRefundId: refundId,
          outcome: 'failed',
          actorId: 'razorpay_webhook',
          error: refundEntity?.error_description || 'Refund failed at Razorpay gateway.',
        });
        outcomeStatus = 'refund_failed_released';
      }
    });

    if (claimResult.alreadyProcessed) {
      res.json({ success: true, duplicate: true, message: 'Webhook event already processed.' });
      return;
    }

    res.json({ success: true, received: eventType, outcome: outcomeStatus });
  } catch (err) {
    next(err);
  }
};
