import { Request, Response } from 'express';
import crypto from 'crypto';
import https from 'https';
import { store } from '../db/store';
import { AuthenticatedRequest } from '../middleware/auth';

function getRazorpayConfig() {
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

function canActOnBooking(req: AuthenticatedRequest, bookingUserId: string): boolean {
  if (req.userIsAdmin || req.userRole === 'admin') return true;
  if (bookingUserId.startsWith('guest_')) {
    return true;
  }
  return Boolean(req.userId && req.userId === bookingUserId);
}

function createRazorpayOrderApi(
  keyId: string,
  keySecret: string,
  amountPaise: number,
  receipt: string,
  notes: Record<string, string>
): Promise<{ ok: boolean; order?: any; error?: string }> {
  return new Promise((resolve) => {
    const auth = Buffer.from(`${keyId}:${keySecret}`).toString('base64');
    const body = JSON.stringify({
      amount: amountPaise,
      currency: 'INR',
      receipt,
      notes,
    });

    const req = https.request(
      'https://api.razorpay.com/v1/orders',
      {
        method: 'POST',
        headers: {
          Authorization: `Basic ${auth}`,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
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
            if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300 && parsed.id) {
              resolve({ ok: true, order: parsed });
            } else {
              resolve({ ok: false, error: parsed?.error?.description || 'Razorpay order creation failed.' });
            }
          } catch {
            resolve({ ok: false, error: 'Invalid response from Razorpay.' });
          }
        });
      }
    );

    req.on('error', (err) => {
      resolve({ ok: false, error: `Could not reach Razorpay: ${err.message}` });
    });

    req.write(body);
    req.end();
  });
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

/**
 * Create payment order strictly from backend booking amount (never trusts frontend amount).
 */
export const createPaymentOrder = async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  const { bookingId } = req.body;
  if (!bookingId) {
    res.status(400).json({ success: false, error: 'bookingId is required.' });
    return;
  }

  store.expireStaleHolds();
  const booking = store.getBookingById(String(bookingId));
  if (!booking) {
    res.status(404).json({ success: false, error: 'Booking not found.' });
    return;
  }

  if (!canActOnBooking(req, booking.userId)) {
    res.status(403).json({ success: false, error: 'Unauthorized to pay for this booking.' });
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

  const venue = store.getVenueById(booking.venueId);
  const venueUpi = booking.venueOwnerUpiId || venue?.ownerUpiId || 'bookmygame@upi';
  const rzp = getRazorpayConfig();

  if (rzp.configured) {
    const amountPaise = Math.round(booking.amount * 100);
    const result = await createRazorpayOrderApi(
      rzp.keyId,
      rzp.keySecret,
      amountPaise,
      booking.bookingRef,
      { bookingId: booking.id, venueId: booking.venueId }
    );

    if (!result.ok || !result.order) {
      res.status(502).json({ success: false, error: result.error || 'Razorpay order error.' });
      return;
    }

    booking.razorpayOrderId = result.order.id;
    booking.paymentMethod = 'razorpay';
    store.saveBookingUpdates(booking);

    res.json({
      success: true,
      mode: 'razorpay',
      data: {
        orderId: result.order.id,
        amount: booking.amount,
        amountPaise,
        currency: 'INR',
        razorpayKeyId: rzp.keyId,
        bookingRef: booking.bookingRef,
      },
    });
    return;
  }

  // Honest Direct UPI mode (no fake Razorpay credentials)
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
};

/**
 * Verify Razorpay signature using timing-safe HMAC-SHA256.
 * Never accepts unverified frontend self-approvals.
 */
export const verifyRazorpayPayment = (req: AuthenticatedRequest, res: Response): void => {
  const { bookingId, razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body || {};

  const rzp = getRazorpayConfig();
  if (!rzp.configured) {
    res.status(503).json({
      success: false,
      error: 'Razorpay credentials are not configured. Use Direct UPI UTR submission for manual owner verification.'
    });
    return;
  }

  if (!bookingId || !razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
    res.status(400).json({
      success: false,
      error: 'Missing Razorpay verification fields (bookingId, razorpay_order_id, razorpay_payment_id, razorpay_signature).'
    });
    return;
  }

  const booking = store.getBookingById(String(bookingId));
  if (!booking) {
    res.status(404).json({ success: false, error: 'Booking not found.' });
    return;
  }

  if (!canActOnBooking(req, booking.userId)) {
    res.status(403).json({ success: false, error: 'Unauthorized.' });
    return;
  }

  if (booking.paymentStatus === 'paid') {
    res.status(409).json({ success: false, error: 'Duplicate payment rejected: booking is already paid.' });
    return;
  }

  if (booking.razorpayOrderId && booking.razorpayOrderId !== razorpay_order_id) {
    res.status(400).json({ success: false, error: 'Order ID mismatch for this booking.' });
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
      error: 'Invalid Razorpay payment signature. Payment not confirmed.'
    });
    return;
  }

  booking.razorpayOrderId = String(razorpay_order_id);
  booking.razorpayPaymentId = String(razorpay_payment_id);
  booking.paymentMethod = 'razorpay';
  booking.notes = `Verified Razorpay Payment ID: ${razorpay_payment_id}`;

  const updated = store.updateBookingStatus(booking.id, 'confirmed', 'paid', req.userId || booking.userId);
  res.json({
    success: true,
    message: 'Payment signature verified and slot confirmed!',
    data: updated
  });
};

/**
 * Honest Direct UPI UTR submission:
 * Records the player's real UPI transaction UTR as 'pending_verification' (NOT falsely 'paid'),
 * waiting for Turf Owner or Admin confirmation against their UPI statement.
 */
export const submitDirectUpiUtr = (req: AuthenticatedRequest, res: Response): void => {
  const { bookingId, utrNumber } = req.body || {};

  if (!bookingId || !utrNumber) {
    res.status(400).json({
      success: false,
      error: 'bookingId and your UPI UTR / Transaction Reference ID are required.'
    });
    return;
  }

  const cleanUtr = String(utrNumber).trim().toUpperCase();
  if (!/^[A-Z0-9]{8,30}$/.test(cleanUtr)) {
    res.status(400).json({
      success: false,
      error: 'Invalid UPI UTR / Reference format (must be 8–30 alphanumeric characters, e.g. 12-digit UTR).'
    });
    return;
  }

  store.expireStaleHolds();
  const booking = store.getBookingById(String(bookingId));
  if (!booking) {
    res.status(404).json({ success: false, error: 'Booking not found.' });
    return;
  }

  if (!canActOnBooking(req, booking.userId)) {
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

  if (store.isUtrAlreadyUsed(cleanUtr, booking.id)) {
    res.status(409).json({
      success: false,
      error: `UPI Reference "${cleanUtr}" was already submitted on another booking.`
    });
    return;
  }

  booking.paymentMethod = 'upi';
  booking.utrReference = cleanUtr;
  booking.notes = `Direct UPI UTR ${cleanUtr} submitted by player — pending owner verification.`;

  const updated = store.updateBookingStatus(
    booking.id,
    'confirmed',
    'pending_verification',
    req.userId || booking.userId
  );

  res.json({
    success: true,
    message: `UTR ${cleanUtr} recorded! Your slot is confirmed and pending turf owner UPI verification.`,
    data: updated
  });
};

/**
 * Razorpay Webhook endpoint with raw-body HMAC signature verification and duplicate event idempotency.
 */
export const handleRazorpayWebhook = (req: Request & { rawBody?: Buffer }, res: Response): void => {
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

  const expected = crypto
    .createHmac('sha256', webhookSecret)
    .update(req.rawBody)
    .digest('hex');

  const sigBuf = Buffer.from(signature, 'utf8');
  const expBuf = Buffer.from(expected, 'utf8');
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    res.status(400).json({ success: false, error: 'Invalid Razorpay webhook signature.' });
    return;
  }

  const eventId = (req.headers['x-razorpay-event-id'] as string) || `${req.body?.event}_${req.body?.payload?.payment?.entity?.id}`;
  if (eventId && store.hasProcessedWebhook(eventId)) {
    res.json({ success: true, duplicate: true, message: 'Webhook event already processed.' });
    return;
  }

  const eventType = req.body?.event;
  const paymentEntity = req.body?.payload?.payment?.entity;
  const orderId = paymentEntity?.order_id;
  const bookingIdNote = paymentEntity?.notes?.bookingId;

  const booking =
    (bookingIdNote ? store.getBookingById(String(bookingIdNote)) : undefined) ||
    (orderId ? store.findBookingByRazorpayOrderId(String(orderId)) : undefined);

  if (booking) {
    if (eventType === 'payment.captured') {
      booking.razorpayPaymentId = paymentEntity.id;
      store.updateBookingStatus(booking.id, 'confirmed', 'paid', 'razorpay_webhook');
    } else if (eventType === 'payment.failed') {
      store.updateBookingStatus(booking.id, 'cancelled', 'failed', 'razorpay_webhook');
    } else if (eventType === 'refund.processed') {
      store.updateBookingStatus(booking.id, 'cancelled', 'refunded', 'razorpay_webhook');
    }
  }

  if (eventId) {
    store.markWebhookProcessed(eventId);
  }

  res.json({ success: true, received: eventType });
};
