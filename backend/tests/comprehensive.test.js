const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const jwt = require('jsonwebtoken');

const TEST_PORT = 5099;
const TEST_JWT_SECRET = 'test_jwt_secret_minimum_32_characters_long_for_audit_2026';
const TEST_RZP_KEY = 'rzp_test_bookmygame_audit';
const TEST_RZP_SECRET = 'rzp_test_secret_audit_key_123456';
const TEST_RZP_WEBHOOK_SECRET = 'rzp_webhook_secret_audit_123456';

process.env.PORT = String(TEST_PORT);
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = TEST_JWT_SECRET;
process.env.GOOGLE_CLIENT_ID = 'test-google-client-id.apps.googleusercontent.com';
process.env.RAZORPAY_KEY_ID = TEST_RZP_KEY;
process.env.RAZORPAY_KEY_SECRET = TEST_RZP_SECRET;
process.env.RAZORPAY_WEBHOOK_SECRET = TEST_RZP_WEBHOOK_SECRET;

const DATA_FILE = path.join(__dirname, '..', 'data.json');
const originalDataBackup = fs.existsSync(DATA_FILE) ? fs.readFileSync(DATA_FILE, 'utf-8') : null;

const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;

async function apiReq(pathname, options = {}) {
  const res = await fetch(`${BASE_URL}${pathname}`, {
    method: options.method || 'GET',
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
    body: options.body !== undefined ? (typeof options.body === 'string' ? options.body : JSON.stringify(options.body)) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: res.status, headers: res.headers, body: json };
}

function signTestJwt(user, expiresIn = '1h') {
  return jwt.sign(
    { id: user.id, email: user.email, name: user.name, role: user.role, jti: crypto.randomUUID() },
    TEST_JWT_SECRET,
    { expiresIn }
  );
}

function getFutureIstDate(daysAhead = 2) {
  const istMs = Date.now() + 5.5 * 3600 * 1000 + daysAhead * 86400 * 1000;
  return new Date(istMs).toISOString().split('T')[0];
}

function getPastIstDate() {
  const istMs = Date.now() + 5.5 * 3600 * 1000 - 2 * 86400 * 1000;
  return new Date(istMs).toISOString().split('T')[0];
}

async function runTests() {
  // Start real Express server via dist/server.js
  require('../dist/server.js');
  const { store } = require('../dist/db/store.js');

  // Seed isolated test users directly into store for JWT authentication verification
  const playerUser = store.createUser({
    id: 'usr_test_player_1',
    name: 'Test Player',
    email: 'test.player@example.com',
    role: 'player',
    authProvider: 'google',
    emailVerified: true,
    createdAt: new Date().toISOString(),
  });
  const owner1User = store.createUser({
    id: 'usr_test_owner_1',
    name: 'Owner One',
    email: 'owner1@example.com',
    role: 'owner',
    authProvider: 'google',
    emailVerified: true,
    createdAt: new Date().toISOString(),
  });
  const owner2User = store.createUser({
    id: 'usr_test_owner_2',
    name: 'Owner Two',
    email: 'owner2@example.com',
    role: 'owner',
    authProvider: 'google',
    emailVerified: true,
    createdAt: new Date().toISOString(),
  });
  const adminUser = store.createUser({
    id: 'usr_test_admin_1',
    name: 'Platform Admin',
    email: 'bookmygame07@gmail.com',
    role: 'admin',
    authProvider: 'google',
    emailVerified: true,
    createdAt: new Date().toISOString(),
  });

  const playerToken = signTestJwt(playerUser);
  const owner1Token = signTestJwt(owner1User);
  const owner2Token = signTestJwt(owner2User);
  const adminToken = signTestJwt(adminUser);
  const expiredToken = signTestJwt(playerUser, '-10s');

  const results = [];
  async function testCase(name, fn) {
    try {
      await fn();
      results.push({ name, passed: true });
      console.log(`PASS: ${name}`);
    } catch (err) {
      results.push({ name, passed: false, error: err.message });
      console.error(`FAIL: ${name} -> ${err.message}`);
    }
  }

  const PNG_DATA_URI = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const SVG_XSS_URI = 'data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9ImFsZXJ0KDEpIj48L3N2Zz4=';

  let createdVenueId = '';
  let bookingForUpiId = '';
  let bookingForRazorpayId = '';
  let bookingForCancelRefundId = '';
  const futureDate = getFutureIstDate(3);

  try {
    // =====================================================
    // A. AUTHENTICATION, AUTHORIZATION & SECURITY HEADERS
    // =====================================================
    await testCase('A1: Security headers & health endpoint active', async () => {
      const r = await apiReq('/api/health');
      assert.strictEqual(r.status, 200);
      assert.strictEqual(r.headers.get('x-content-type-options'), 'nosniff');
      assert.strictEqual(r.headers.get('x-frame-options'), 'SAMEORIGIN');
    });

    await testCase('A2: Invalid & missing Google credentials rejected', async () => {
      const r1 = await apiReq('/api/auth/google', { method: 'POST', body: {} });
      assert.strictEqual(r1.status, 400);
      const r2 = await apiReq('/api/auth/google', { method: 'POST', body: { credential: 'bad.jwt.token' } });
      assert.strictEqual(r2.status, 401);
    });

    await testCase('A3: Expired JWT rejected (403)', async () => {
      const r = await apiReq('/api/auth/me', { headers: { Authorization: `Bearer ${expiredToken}` } });
      assert.strictEqual(r.status, 403);
    });

    await testCase('A4: Unauthenticated owner/admin endpoints blocked (401)', async () => {
      const r1 = await apiReq('/api/owner/venues');
      assert.strictEqual(r1.status, 401);
      const r2 = await apiReq('/api/admin/overview');
      assert.strictEqual(r2.status, 401);
      const r3 = await apiReq('/api/owner/backup/export');
      assert.strictEqual(r3.status, 401);
    });

    await testCase('A5: RBAC blocks Player from Owner & Admin endpoints (403)', async () => {
      const r1 = await apiReq('/api/owner/venues', { headers: { Authorization: `Bearer ${playerToken}` } });
      assert.strictEqual(r1.status, 403);
      const r2 = await apiReq('/api/admin/overview', { headers: { Authorization: `Bearer ${playerToken}` } });
      assert.strictEqual(r2.status, 403);
      const r3 = await apiReq('/api/owner/backup/export', { headers: { Authorization: `Bearer ${owner1Token}` } });
      assert.strictEqual(r3.status, 403);
    });

    await testCase('A6: Refresh rotates token & Logout revokes JWT on server', async () => {
      const tempToken = signTestJwt(playerUser);
      const refreshRes = await apiReq('/api/auth/refresh', {
        method: 'POST',
        headers: { Authorization: `Bearer ${tempToken}` },
      });
      assert.strictEqual(refreshRes.status, 200);
      const rotatedToken = refreshRes.body.data.token;
      assert.ok(rotatedToken && rotatedToken !== tempToken);

      // Old token must now be rejected
      const oldCheck = await apiReq('/api/auth/me', { headers: { Authorization: `Bearer ${tempToken}` } });
      assert.strictEqual(oldCheck.status, 401);

      // Logout rotated token
      const outRes = await apiReq('/api/auth/logout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${rotatedToken}` },
      });
      assert.strictEqual(outRes.status, 200);

      const postLogout = await apiReq('/api/auth/me', { headers: { Authorization: `Bearer ${rotatedToken}` } });
      assert.strictEqual(postLogout.status, 401);
    });

    // =====================================================
    // E & F: OWNER FACILITY LIFECYCLE & ADMIN VERIFICATION
    // =====================================================
    await testCase('E1: Unsafe SVG XSS upload rejected by Owner creation (400)', async () => {
      const r = await apiReq('/api/owner/venues', {
        method: 'POST',
        headers: { Authorization: `Bearer ${owner1Token}` },
        body: {
          name: 'XSS Arena',
          area: 'Budhawarpet',
          pricePerHour: 1000,
          ownerFullName: 'Owner One',
          ownerPhone: '9876543210',
          governmentIdNumber: 'EB-991122',
          ownerUpiId: 'owner1@okaxis',
          images: [SVG_XSS_URI],
          sports: ['cricket'],
        },
      });
      assert.strictEqual(r.status, 400);
    });

    await testCase('E2: New facility starts unverified & inactive (Admin verification required)', async () => {
      const r = await apiReq('/api/owner/venues', {
        method: 'POST',
        headers: { Authorization: `Bearer ${owner1Token}` },
        body: {
          name: 'Kurnool Elite Turf',
          area: 'Budhawarpet',
          pricePerHour: 1000,
          weekendPricePerHour: 1000,
          openHour: 6,
          closeHour: 22,
          ownerFullName: 'Owner One',
          ownerPhone: '9876543210',
          governmentIdNumber: 'EB-778899',
          ownerUpiId: 'owner1@okaxis',
          images: [PNG_DATA_URI],
          sports: ['cricket', 'pickleball'],
        },
      });
      assert.strictEqual(r.status, 201);
      createdVenueId = r.body.data.id;
      assert.strictEqual(r.body.data.isVerified, false);
      assert.strictEqual(r.body.data.verificationStatus, 'pending');
      assert.strictEqual(r.body.data.isActive, false);
      assert.strictEqual(r.body.data.commissionRate, 0.05);

      // Verify it does NOT appear in public venues catalog yet
      const pub = await apiReq('/api/venues');
      assert.strictEqual(pub.body.data.some((v) => v.id === createdVenueId), false);
    });

    await testCase('E3: Unauthorized cross-owner edit/delete/toggle rejected (403)', async () => {
      const r1 = await apiReq(`/api/owner/venues/${createdVenueId}`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${owner2Token}` },
        body: { pricePerHour: 10 },
      });
      assert.strictEqual(r1.status, 403);

      const r2 = await apiReq(`/api/owner/venues/${createdVenueId}/toggle`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${owner2Token}` },
      });
      assert.strictEqual(r2.status, 403);
    });

    await testCase('E4: Owner cannot self-activate unverified venue (403)', async () => {
      const r = await apiReq(`/api/owner/venues/${createdVenueId}/toggle`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${owner1Token}` },
      });
      assert.strictEqual(r.status, 403);
    });

    await testCase('F1: Admin verifies facility & makes it live in public catalog', async () => {
      const r = await apiReq(`/api/admin/venues/${createdVenueId}/verify`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${adminToken}` },
        body: { status: 'verified' },
      });
      assert.strictEqual(r.status, 200);
      assert.strictEqual(r.body.data.isVerified, true);
      assert.strictEqual(r.body.data.isActive, true);

      const pub = await apiReq('/api/venues');
      assert.strictEqual(pub.body.data.some((v) => v.id === createdVenueId), true);
    });

    await testCase('E5: True owner can edit own facility details', async () => {
      const r = await apiReq(`/api/owner/venues/${createdVenueId}`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${owner1Token}` },
        body: { description: 'Updated FIFA standard turf in Kurnool' },
      });
      assert.strictEqual(r.status, 200);
      assert.strictEqual(r.body.data.description, 'Updated FIFA standard turf in Kurnool');
    });

    // =====================================================
    // B. BOOKING ENGINE & ATOMIC CONCURRENCY LOCKING
    // =====================================================
    await testCase('B1: Invalid booking date, past date, bad hour, wrong sport rejected (400)', async () => {
      const pastRes = await apiReq('/api/bookings', {
        method: 'POST',
        headers: { Authorization: `Bearer ${playerToken}` },
        body: {
          venueId: createdVenueId,
          sportSlug: 'cricket',
          date: getPastIstDate(),
          startHour: 10,
          hours: 1,
          playerName: 'Test Player',
          playerPhone: '9876543210',
        },
      });
      assert.strictEqual(pastRes.status, 400);

      const badHourRes = await apiReq('/api/bookings', {
        method: 'POST',
        headers: { Authorization: `Bearer ${playerToken}` },
        body: {
          venueId: createdVenueId,
          sportSlug: 'cricket',
          date: futureDate,
          startHour: 23,
          hours: 1,
          playerName: 'Test Player',
          playerPhone: '9876543210',
        },
      });
      assert.strictEqual(badHourRes.status, 400);

      const badSportRes = await apiReq('/api/bookings', {
        method: 'POST',
        headers: { Authorization: `Bearer ${playerToken}` },
        body: {
          venueId: createdVenueId,
          sportSlug: 'swimming',
          date: futureDate,
          startHour: 10,
          hours: 1,
          playerName: 'Test Player',
          playerPhone: '9876543210',
        },
      });
      assert.strictEqual(badSportRes.status, 400);
    });

    await testCase('B2: Simultaneous concurrent bookings allow strictly 1 winner & reject 9 (409)', async () => {
      const concurrentReqs = Array.from({ length: 10 }, (_, idx) =>
        apiReq('/api/bookings', {
          method: 'POST',
          headers: { Authorization: `Bearer ${playerToken}` },
          body: {
            venueId: createdVenueId,
            sportSlug: 'cricket',
            date: futureDate,
            startHour: 18,
            hours: 1,
            playerName: `Concurrent Player ${idx}`,
            playerPhone: '9876543210',
            paymentMethod: 'pay_at_venue',
          },
        })
      );

      const responses = await Promise.all(concurrentReqs);
      const successes = responses.filter((r) => r.status === 201);
      const conflicts = responses.filter((r) => r.status === 409);
      assert.strictEqual(successes.length, 1, `Expected 1 success, got ${successes.length}`);
      assert.strictEqual(conflicts.length, 9, `Expected 9 conflicts, got ${conflicts.length}`);
      bookingForCancelRefundId = successes[0].body.data.id;
      assert.strictEqual(successes[0].body.data.baseAmount, 1000);
      assert.strictEqual(successes[0].body.data.platformCommission, 50);
      assert.strictEqual(successes[0].body.data.amount, 1050);
    });

    await testCase('B3: Overlapping multi-hour booking rejected (409)', async () => {
      const overlapRes = await apiReq('/api/bookings', {
        method: 'POST',
        headers: { Authorization: `Bearer ${playerToken}` },
        body: {
          venueId: createdVenueId,
          sportSlug: 'cricket',
          date: futureDate,
          startHour: 17,
          hours: 2, // 17:00-19:00 overlaps 18:00-19:00
          playerName: 'Overlap Tester',
          playerPhone: '9876543210',
        },
      });
      assert.strictEqual(overlapRes.status, 409);
    });

    await testCase('B4: Expired temporary payment hold automatically releases slot', async () => {
      const holdRes = await apiReq('/api/bookings', {
        method: 'POST',
        headers: { Authorization: `Bearer ${playerToken}` },
        body: {
          venueId: createdVenueId,
          sportSlug: 'pickleball',
          date: futureDate,
          startHour: 15,
          hours: 1,
          playerName: 'Hold Player',
          playerPhone: '9876543210',
          paymentMethod: 'upi',
        },
      });
      assert.strictEqual(holdRes.status, 201);
      assert.strictEqual(holdRes.body.data.status, 'pending_payment');

      // Backdate holdExpiresAt to simulate 10-min timeout expiration
      const b = store.getBookingById(holdRes.body.data.id);
      b.holdExpiresAt = new Date(Date.now() - 60 * 1000).toISOString();
      store.saveBookingUpdates(b);

      const retryRes = await apiReq('/api/bookings', {
        method: 'POST',
        headers: { Authorization: `Bearer ${playerToken}` },
        body: {
          venueId: createdVenueId,
          sportSlug: 'pickleball',
          date: futureDate,
          startHour: 15,
          hours: 1,
          playerName: 'Next Player',
          playerPhone: '9876543211',
          paymentMethod: 'upi',
        },
      });
      assert.strictEqual(retryRes.status, 201);
      bookingForUpiId = retryRes.body.data.id;
    });

    // =====================================================
    // C & D: PAYMENTS (UPI UTR + RAZORPAY + WEBHOOK) & 5% COMMISSION
    // =====================================================
    await testCase('C1: Direct UPI UTR marks pending_verification (not falsely paid) & blocks duplicate UTR', async () => {
      const badUtr = await apiReq('/api/payments/submit-upi', {
        method: 'POST',
        headers: { Authorization: `Bearer ${playerToken}` },
        body: { bookingId: bookingForUpiId, utrNumber: 'BAD!' },
      });
      assert.strictEqual(badUtr.status, 400);

      const goodUtr = await apiReq('/api/payments/submit-upi', {
        method: 'POST',
        headers: { Authorization: `Bearer ${playerToken}` },
        body: { bookingId: bookingForUpiId, utrNumber: 'UTR431987654321' },
      });
      assert.strictEqual(goodUtr.status, 200);
      assert.strictEqual(goodUtr.body.data.paymentStatus, 'pending_verification');

      // Owner confirms UPI paid -> transitions to paid & accrues 5% commission (₹50)
      const ownerConfirm = await apiReq(`/api/owner/bookings/${bookingForUpiId}/confirm-payment`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${owner1Token}` },
      });
      assert.strictEqual(ownerConfirm.status, 200);
      assert.strictEqual(ownerConfirm.body.data.paymentStatus, 'paid');

      const v = store.getVenueById(createdVenueId);
      assert.strictEqual(v.unpaidCommission, 50);
    });

    await testCase('C2: Razorpay invalid signature rejected, valid HMAC succeeds, duplicate payment blocked', async () => {
      const bkRes = await apiReq('/api/bookings', {
        method: 'POST',
        headers: { Authorization: `Bearer ${playerToken}` },
        body: {
          venueId: createdVenueId,
          sportSlug: 'cricket',
          date: futureDate,
          startHour: 16,
          hours: 1,
          playerName: 'Razorpay Player',
          playerPhone: '9876543212',
          paymentMethod: 'razorpay',
        },
      });
      assert.strictEqual(bkRes.status, 201);
      bookingForRazorpayId = bkRes.body.data.id;

      // Simulate order ID bound on booking as returned by /create-order
      const bkObj = store.getBookingById(bookingForRazorpayId);
      bkObj.razorpayOrderId = 'order_test_999111';
      store.saveBookingUpdates(bkObj);

      // Invalid signature must fail
      const badVerify = await apiReq('/api/payments/verify', {
        method: 'POST',
        headers: { Authorization: `Bearer ${playerToken}` },
        body: {
          bookingId: bookingForRazorpayId,
          razorpay_order_id: 'order_test_999111',
          razorpay_payment_id: 'pay_test_123456',
          razorpay_signature: 'tampered_invalid_signature',
        },
      });
      assert.strictEqual(badVerify.status, 400);

      // Valid HMAC-SHA256 signature must succeed
      const validSig = crypto
        .createHmac('sha256', TEST_RZP_SECRET)
        .update('order_test_999111|pay_test_123456')
        .digest('hex');

      const goodVerify = await apiReq('/api/payments/verify', {
        method: 'POST',
        headers: { Authorization: `Bearer ${playerToken}` },
        body: {
          bookingId: bookingForRazorpayId,
          razorpay_order_id: 'order_test_999111',
          razorpay_payment_id: 'pay_test_123456',
          razorpay_signature: validSig,
        },
      });
      assert.strictEqual(goodVerify.status, 200);
      assert.strictEqual(goodVerify.body.data.paymentStatus, 'paid');

      // Duplicate payment rejected (409)
      const dupPay = await apiReq('/api/payments/verify', {
        method: 'POST',
        headers: { Authorization: `Bearer ${playerToken}` },
        body: {
          bookingId: bookingForRazorpayId,
          razorpay_order_id: 'order_test_999111',
          razorpay_payment_id: 'pay_test_123456',
          razorpay_signature: validSig,
        },
      });
      assert.strictEqual(dupPay.status, 409);

      const v = store.getVenueById(createdVenueId);
      assert.strictEqual(v.unpaidCommission, 100); // ₹50 + ₹50
    });

    await testCase('C3: Razorpay Webhook rejects bad signature & handles duplicate events idempotently', async () => {
      const payload = JSON.stringify({
        event: 'payment.captured',
        payload: {
          payment: {
            entity: {
              id: 'pay_wh_001',
              order_id: 'order_wh_001',
              notes: { bookingId: bookingForCancelRefundId },
            },
          },
        },
      });

      const badWh = await apiReq('/api/payments/webhook', {
        method: 'POST',
        headers: { 'x-razorpay-signature': 'wrong_sig', 'x-razorpay-event-id': 'evt_test_001' },
        body: payload,
      });
      assert.strictEqual(badWh.status, 400);

      const goodWhSig = crypto.createHmac('sha256', TEST_RZP_WEBHOOK_SECRET).update(payload).digest('hex');
      const wh1 = await apiReq('/api/payments/webhook', {
        method: 'POST',
        headers: { 'x-razorpay-signature': goodWhSig, 'x-razorpay-event-id': 'evt_test_001' },
        body: payload,
      });
      assert.strictEqual(wh1.status, 200);
      assert.strictEqual(store.getVenueById(createdVenueId).unpaidCommission, 150);

      // Duplicate webhook event must NOT re-accrue commission
      const wh2 = await apiReq('/api/payments/webhook', {
        method: 'POST',
        headers: { 'x-razorpay-signature': goodWhSig, 'x-razorpay-event-id': 'evt_test_001' },
        body: payload,
      });
      assert.strictEqual(wh2.status, 200);
      assert.strictEqual(wh2.body.duplicate, true);
      assert.strictEqual(store.getVenueById(createdVenueId).unpaidCommission, 150);
    });

    await testCase('D1: Cancelling paid booking refunds & reverses 5% commission accrual', async () => {
      const cancelRes = await apiReq(`/api/bookings/${bookingForCancelRefundId}/cancel`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${playerToken}` },
      });
      assert.strictEqual(cancelRes.status, 200);
      assert.strictEqual(cancelRes.body.data.status, 'cancelled');
      assert.strictEqual(cancelRes.body.data.paymentStatus, 'refunded');
      // Commission should reverse ₹150 -> ₹100
      assert.strictEqual(store.getVenueById(createdVenueId).unpaidCommission, 100);
    });

    await testCase('D2: Duplicate settlement prevention & exact balance clearance', async () => {
      const noRef = await apiReq(`/api/owner/venues/${createdVenueId}/settle-commission`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${owner1Token}` },
        body: { amount: 100, ref: '' },
      });
      assert.strictEqual(noRef.status, 400);

      const okSettle = await apiReq(`/api/owner/venues/${createdVenueId}/settle-commission`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${owner1Token}` },
        body: { amount: 100, ref: 'UTR_SETTLE_001' },
      });
      assert.strictEqual(okSettle.status, 200);
      assert.strictEqual(okSettle.body.data.unpaidCommission, 0);

      // Duplicate settlement ref rejected even if balance were >0, or 0 balance rejected
      const dupSettle = await apiReq(`/api/owner/venues/${createdVenueId}/settle-commission`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${owner1Token}` },
        body: { amount: 100, ref: 'UTR_SETTLE_001' },
      });
      assert.strictEqual(dupSettle.status, 400);
    });

    await testCase('F2: Admin ledger, audit logs, and user role updates work cleanly', async () => {
      const commRes = await apiReq('/api/admin/commissions', {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      assert.strictEqual(commRes.status, 200);
      assert.ok(Array.isArray(commRes.body.data.ledger) && commRes.body.data.ledger.length >= 4);
      assert.strictEqual(commRes.body.data.settlements.length, 1);

      const audRes = await apiReq('/api/admin/audit-logs', {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      assert.strictEqual(audRes.status, 200);
      assert.ok(audRes.body.data.some((l) => l.action === 'VENUE_VERIFIED'));

      const roleRes = await apiReq(`/api/admin/users/${playerUser.id}/role`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${adminToken}` },
        body: { role: 'owner' },
      });
      assert.strictEqual(roleRes.status, 200);
      assert.strictEqual(roleRes.body.data.role, 'owner');
    });
  } finally {
    // Restore original data.json cleanly so zero test records remain in production/local store
    if (originalDataBackup !== null) {
      fs.writeFileSync(DATA_FILE, originalDataBackup, 'utf-8');
    } else if (fs.existsSync(DATA_FILE)) {
      fs.unlinkSync(DATA_FILE);
    }
  }

  const passed = results.filter((r) => r.passed).length;
  const failed = results.filter((r) => !r.passed).length;
  console.log(`\n========================================`);
  console.log(`TEST SUMMARY: ${passed} PASSED, ${failed} FAILED (of ${results.length})`);
  console.log(`========================================`);
  process.exit(failed > 0 ? 1 : 0);
}

runTests().catch((err) => {
  console.error('Fatal test harness error:', err);
  if (originalDataBackup !== null) {
    fs.writeFileSync(DATA_FILE, originalDataBackup, 'utf-8');
  }
  process.exit(1);
});
