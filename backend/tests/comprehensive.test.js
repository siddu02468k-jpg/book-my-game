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
process.env.BACKUP_ENCRYPTION_KEY = 'test_backup_encryption_key_minimum_32_characters_2026';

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
  const { spawnSync } = require('child_process');
  // Start real Express server via dist/server.js and await readyPromise
  const srv = require('../dist/server.js');
  await srv.readyPromise;
  const { store } = require('../dist/db/store.js');

  // Seed isolated test users directly into store for JWT authentication verification
  const playerUser = await store.createUser({
    id: 'usr_test_player_1',
    name: 'Test Player',
    email: 'test.player@example.com',
    role: 'player',
    authProvider: 'google',
    emailVerified: true,
    createdAt: new Date().toISOString(),
  });
  const owner1User = await store.createUser({
    id: 'usr_test_owner_1',
    name: 'Owner One',
    email: 'owner1@example.com',
    role: 'owner',
    authProvider: 'google',
    emailVerified: true,
    createdAt: new Date().toISOString(),
  });
  const owner2User = await store.createUser({
    id: 'usr_test_owner_2',
    name: 'Owner Two',
    email: 'owner2@example.com',
    role: 'owner',
    authProvider: 'google',
    emailVerified: true,
    createdAt: new Date().toISOString(),
  });
  const adminUser = await store.createUser({
    id: 'usr_test_admin_1',
    name: 'Platform Admin',
    email: 'bookmygame07@gmail.com',
    role: 'admin',
    authProvider: 'google',
    emailVerified: true,
    createdAt: new Date().toISOString(),
  });

  let playerToken = signTestJwt(playerUser);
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

    await testCase('A7: Production startup fails safely when required secrets/DB are missing', async () => {
      const cfgCheck = spawnSync(
        process.execPath,
        [
          '-e',
          'const { assertSafeProductionConfig } = require("./dist/config/env.js"); assertSafeProductionConfig();',
        ],
        {
          cwd: path.resolve(__dirname, '..'),
          env: { ...process.env, NODE_ENV: 'production', JWT_SECRET: 'short', DATABASE_URL: '', ALLOW_JSON_FALLBACK: 'false' },
          encoding: 'utf-8',
        }
      );
      assert.notStrictEqual(cfgCheck.status, 0);
      assert.ok((cfgCheck.stderr || '').includes('JWT_SECRET') || (cfgCheck.stderr || '').includes('FATAL CONFIG'));
    });

    await testCase('A8: Users cannot self-assign admin role (403) and last admin cannot be demoted (400)', async () => {
      const escalate = await apiReq('/api/auth/google', {
        method: 'POST',
        body: { credential: 'fake.jwt.payload', role: 'admin' },
      });
      assert.strictEqual(escalate.status, 403);

      const demoteLastAdmin = await apiReq(`/api/admin/users/${adminUser.id}/role`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${adminToken}` },
        body: { role: 'player' },
      });
      assert.strictEqual(demoteLastAdmin.status, 400);
    });

    await testCase('A9: getJwtSecret() throws in production without generating fallback secrets', async () => {
      const jwtGuard = spawnSync(
        process.execPath,
        ['-e', 'const { getJwtSecret } = require("./dist/middleware/auth.js"); getJwtSecret();'],
        {
          cwd: path.resolve(__dirname, '..'),
          env: { ...process.env, NODE_ENV: 'production', JWT_SECRET: 'too_short' },
          encoding: 'utf-8',
        }
      );
      assert.notStrictEqual(jwtGuard.status, 0);
      assert.ok((jwtGuard.stderr || '').includes('CRITICAL SECURITY'));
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
          headers: {
            Authorization: `Bearer ${playerToken}`,
            'x-forwarded-for': `198.51.100.${10 + idx}`,
          },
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
      const b = await store.getBookingById(holdRes.body.data.id);
      b.holdExpiresAt = new Date(Date.now() - 60 * 1000).toISOString();
      await store.saveBookingUpdates(b);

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

      const v = await store.getVenueById(createdVenueId);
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
      const bkObj = await store.getBookingById(bookingForRazorpayId);
      bkObj.razorpayOrderId = 'order_test_999111';
      await store.saveBookingUpdates(bkObj);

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

      const v = await store.getVenueById(createdVenueId);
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
      assert.strictEqual((await store.getVenueById(createdVenueId)).unpaidCommission, 150);

      // Duplicate webhook event must NOT re-accrue commission
      const wh2 = await apiReq('/api/payments/webhook', {
        method: 'POST',
        headers: { 'x-razorpay-signature': goodWhSig, 'x-razorpay-event-id': 'evt_test_001' },
        body: payload,
      });
      assert.strictEqual(wh2.status, 200);
      assert.strictEqual(wh2.body.duplicate, true);
      assert.strictEqual((await store.getVenueById(createdVenueId)).unpaidCommission, 150);
    });

    await testCase('D1: Cancellation separates customer refund from 5% commission reversal & requires manual payout confirmation', async () => {
      // 1) Cancelling Direct UPI paid booking cancels slot & sets manual_refund_required WITHOUT prematurely marking paid refund/reversing commission
      const upiCancelRes = await apiReq(`/api/bookings/${bookingForUpiId}/cancel`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${playerToken}` },
      });
      assert.strictEqual(upiCancelRes.status, 202);
      assert.strictEqual(upiCancelRes.body.data.status, 'cancelled');
      assert.strictEqual(upiCancelRes.body.data.paymentStatus, 'paid');
      assert.strictEqual(upiCancelRes.body.data.refundStatus, 'manual_refund_required');
      assert.strictEqual(upiCancelRes.body.data.pendingRefundAmount, 1050);
      assert.strictEqual(upiCancelRes.body.data.refundAmount || 0, 0);
      assert.strictEqual(upiCancelRes.body.data.commissionReversed || 0, 0);
      assert.strictEqual((await store.getVenueById(createdVenueId)).unpaidCommission, 150);

      // 2) Owner confirms manual UPI customer refund completed -> NOW sets refunded, reverses ₹50 commission & blocks duplicate (409)
      const manualRefundConfirm = await apiReq('/api/payments/refund/confirm-manual', {
        method: 'POST',
        headers: { Authorization: `Bearer ${owner1Token}` },
        body: { bookingId: bookingForUpiId, reference: 'UPI-REF-D1-001' },
      });
      assert.strictEqual(manualRefundConfirm.status, 200);
      assert.strictEqual(manualRefundConfirm.body.data.refundStatus, 'refunded');
      assert.strictEqual(manualRefundConfirm.body.data.paymentStatus, 'refunded');
      assert.strictEqual(manualRefundConfirm.body.data.refundAmount, 1050);
      assert.strictEqual(manualRefundConfirm.body.data.commissionReversed, 50);
      assert.strictEqual((await store.getVenueById(createdVenueId)).unpaidCommission, 100);

      const dupRefund = await apiReq('/api/payments/refund/confirm-manual', {
        method: 'POST',
        headers: { Authorization: `Bearer ${owner1Token}` },
        body: { bookingId: bookingForUpiId, reference: 'UPI-DUP-CHECK-1' },
      });
      assert.strictEqual(dupRefund.status, 409);

      // 3) Cancelling Razorpay-paid booking with non-live test placeholder fails safely (502 refund_failed) instead of faking refund success
      const rzpCancelAttempt = await apiReq(`/api/bookings/${bookingForCancelRefundId}/cancel`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${playerToken}` },
      });
      assert.strictEqual(rzpCancelAttempt.status, 502);
      assert.strictEqual(rzpCancelAttempt.body.data.refundStatus, 'refund_failed');
      assert.strictEqual((await store.getVenueById(createdVenueId)).unpaidCommission, 100);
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

      // Re-issue playerToken after role change (since role update revokes prior session tokens)
      await new Promise((r) => setTimeout(r, 1100));
      playerToken = signTestJwt({ ...playerUser, role: 'owner' });
    });

    await testCase('D3: Partial refund validation, proportional commission reversal & sensitive data redaction', async () => {
      const pRes = await apiReq('/api/bookings', {
        method: 'POST',
        headers: { Authorization: `Bearer ${playerToken}` },
        body: {
          venueId: createdVenueId,
          sportSlug: 'cricket',
          date: futureDate,
          startHour: 14,
          hours: 1,
          playerName: 'Partial Refund Player',
          playerPhone: '9876543219',
          paymentMethod: 'upi',
        },
      });
      assert.strictEqual(pRes.status, 201);
      const pId = pRes.body.data.id;

      await apiReq('/api/payments/submit-upi', {
        method: 'POST',
        headers: { Authorization: `Bearer ${playerToken}` },
        body: { bookingId: pId, utrNumber: 'UTR999888777666' },
      });
      const paidRes = await apiReq(`/api/owner/bookings/${pId}/confirm-payment`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${owner1Token}` },
      });
      assert.strictEqual(paidRes.status, 200);
      assert.strictEqual((await store.getVenueById(createdVenueId)).unpaidCommission, 50);

      // Reject negative/zero or excessive partial refund
      const badNeg = await apiReq('/api/payments/refund', {
        method: 'POST',
        headers: { Authorization: `Bearer ${owner1Token}` },
        body: { bookingId: pId, amount: -10 },
      });
      assert.strictEqual(badNeg.status, 400);

      const badOver = await apiReq('/api/payments/refund', {
        method: 'POST',
        headers: { Authorization: `Bearer ${owner1Token}` },
        body: { bookingId: pId, amount: 5000 },
      });
      assert.strictEqual(badOver.status, 400);

      // Partial refund (50% = ₹525 of ₹1050) initiates manual_pending -> confirms payout -> reverses ₹25 commission proportionally
      const partialRes = await apiReq('/api/payments/refund', {
        method: 'POST',
        headers: { Authorization: `Bearer ${owner1Token}` },
        body: { bookingId: pId, amount: 525 },
      });
      assert.strictEqual(partialRes.status, 202);
      assert.strictEqual(partialRes.body.data.refundStatus, 'manual_refund_required');
      assert.strictEqual(partialRes.body.data.pendingRefundAmount, 525);
      assert.strictEqual(partialRes.body.data.refundAmount || 0, 0);
      assert.strictEqual((await store.getVenueById(createdVenueId)).unpaidCommission, 50);

      const confirmPartialRes = await apiReq('/api/payments/refund/confirm-manual', {
        method: 'POST',
        headers: { Authorization: `Bearer ${owner1Token}` },
        body: { bookingId: pId, amount: 525, reference: 'UPI-PART-525' },
      });
      assert.strictEqual(confirmPartialRes.status, 200);
      assert.strictEqual(confirmPartialRes.body.data.refundAmount, 525);
      assert.strictEqual(confirmPartialRes.body.data.pendingRefundAmount, 0);
      assert.strictEqual(confirmPartialRes.body.data.commissionReversed, 25);
      assert.strictEqual((await store.getVenueById(createdVenueId)).unpaidCommission, 25);
    });

    await testCase('F3: Admin backup export masks sensitive fields and restores cleanly', async () => {
      const expRes = await apiReq('/api/owner/backup/export', {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      assert.strictEqual(expRes.status, 200);
      assert.ok(Array.isArray(expRes.body.data.venues) && expRes.body.data.venues.length >= 1);
      assert.ok(Array.isArray(expRes.body.data.commissionLedger) && expRes.body.data.commissionLedger.length >= 4);
      // Verify sensitive identifiers are masked and passwordHash/revokedTokens are excluded
      const exportedVenue = expRes.body.data.venues.find((v) => v.id === createdVenueId);
      assert.strictEqual(exportedVenue.governmentIdNumber, '*****8899');
      assert.strictEqual(expRes.body.data.revokedTokens, undefined);
      assert.strictEqual(expRes.body.data.users[0].passwordHash, undefined);

      const restRes = await apiReq('/api/owner/backup/restore', {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` },
        body: { backupData: expRes.body.data },
      });
      assert.strictEqual(restRes.status, 200);
    });

    await testCase('S1: Booking rate limiter enforces 429 Too Many Requests above 25 req/min', async () => {
      let lastStatus = 200;
      let retryHeader = null;
      for (let i = 0; i < 27; i++) {
        const res = await apiReq('/api/bookings', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${playerToken}`,
            'x-forwarded-for': '198.51.100.99',
          },
          body: {}, // hits validation 400 until 26th request triggers 429
        });
        lastStatus = res.status;
        retryHeader = res.headers.get('retry-after');
      }
      assert.strictEqual(lastStatus, 429);
      assert.ok(retryHeader, 'Expected Retry-After header on rate limit 429');
    });

    // =====================================================
    // CODE-REVIEW VERIFICATION SUITE (TESTS 1 - 11)
    // =====================================================
    let multiPartBookingId = '';
    let concurrentOrderBookingId = '';

    await testCase('T1 & T2: Partial refund webhooks preserve cumulative refundAmount, reverse proportional 5% commission, and dedup retries', async () => {
      const startComm = (await store.getVenueById(createdVenueId)).unpaidCommission;
      const bRes = await apiReq('/api/bookings', {
        method: 'POST',
        headers: { Authorization: `Bearer ${playerToken}`, 'x-forwarded-for': '198.51.100.201' },
        body: {
          venueId: createdVenueId,
          sportSlug: 'cricket',
          date: futureDate,
          startHour: 19,
          hours: 1,
          playerName: 'Webhook Refund Player',
          playerPhone: '9876543221',
          paymentMethod: 'razorpay',
        },
      });
      assert.strictEqual(bRes.status, 201);
      multiPartBookingId = bRes.body.data.id;

      const bk = await store.getBookingById(multiPartBookingId);
      bk.razorpayOrderId = 'order_part_ref_1';
      bk.razorpayPaymentId = 'pay_part_ref_1';
      await store.saveBookingUpdates(bk);
      await store.updateBookingStatus(bk.id, 'confirmed', 'paid', 'test_setup');
      assert.strictEqual((await store.getVenueById(createdVenueId)).unpaidCommission, startComm + 50);

      // Partial refund #1 (50% = ₹525 of ₹1050) -> commission reverses ₹25 (NOT full ₹50)
      const p1 = JSON.stringify({
        event: 'refund.processed',
        payload: {
          refund: { entity: { id: 'rfnd_p1', payment_id: 'pay_part_ref_1', amount: 52500, currency: 'INR', notes: { bookingId: multiPartBookingId } } },
        },
      });
      const sig1 = crypto.createHmac('sha256', TEST_RZP_WEBHOOK_SECRET).update(p1).digest('hex');
      const r1 = await apiReq('/api/payments/webhook', {
        method: 'POST',
        headers: { 'x-razorpay-signature': sig1, 'x-razorpay-event-id': 'evt_rfnd_p1' },
        body: p1,
      });
      assert.strictEqual(r1.status, 200);
      assert.strictEqual(r1.body.outcome, 'refunded_partial');
      const after1 = await store.getBookingById(multiPartBookingId);
      assert.strictEqual(after1.refundAmount, 525);
      assert.strictEqual(after1.commissionReversed, 25);
      assert.strictEqual(after1.paymentStatus, 'paid');
      assert.strictEqual((await store.getVenueById(createdVenueId)).unpaidCommission, startComm + 25);

      // Partial refund #2 (remaining 50% = ₹525) -> cumulative ₹1050, reverses remaining ₹25
      const p2 = JSON.stringify({
        event: 'refund.processed',
        payload: {
          refund: { entity: { id: 'rfnd_p2', payment_id: 'pay_part_ref_1', amount: 52500, currency: 'INR', notes: { bookingId: multiPartBookingId } } },
        },
      });
      const sig2 = crypto.createHmac('sha256', TEST_RZP_WEBHOOK_SECRET).update(p2).digest('hex');
      const r2 = await apiReq('/api/payments/webhook', {
        method: 'POST',
        headers: { 'x-razorpay-signature': sig2, 'x-razorpay-event-id': 'evt_rfnd_p2' },
        body: p2,
      });
      assert.strictEqual(r2.status, 200);
      assert.strictEqual(r2.body.outcome, 'refunded_full');
      const after2 = await store.getBookingById(multiPartBookingId);
      assert.strictEqual(after2.refundAmount, 1050);
      assert.strictEqual(after2.commissionReversed, 50);
      assert.strictEqual(after2.paymentStatus, 'refunded');
      assert.strictEqual(after2.status, 'cancelled');
      assert.strictEqual((await store.getVenueById(createdVenueId)).unpaidCommission, startComm);

      // Duplicate delivery with DIFFERENT event ID but SAME refund ID ('rfnd_p2') must NOT reverse anything further
      const rDup = await apiReq('/api/payments/webhook', {
        method: 'POST',
        headers: { 'x-razorpay-signature': sig2, 'x-razorpay-event-id': 'evt_rfnd_p2_retry_diff_id' },
        body: p2,
      });
      assert.strictEqual(rDup.status, 200);
      assert.strictEqual((await store.getVenueById(createdVenueId)).unpaidCommission, startComm);
    });

    await testCase('T3: Concurrent duplicate webhook deliveries process strictly once atomically', async () => {
      const startComm = (await store.getVenueById(createdVenueId)).unpaidCommission;
      const bRes = await apiReq('/api/bookings', {
        method: 'POST',
        headers: { Authorization: `Bearer ${playerToken}`, 'x-forwarded-for': '198.51.100.202' },
        body: {
          venueId: createdVenueId,
          sportSlug: 'cricket',
          date: futureDate,
          startHour: 20,
          hours: 1,
          playerName: 'Concurrent WH Player',
          playerPhone: '9876543222',
          paymentMethod: 'razorpay',
        },
      });
      assert.strictEqual(bRes.status, 201);
      concurrentOrderBookingId = bRes.body.data.id;
      const bk = await store.getBookingById(concurrentOrderBookingId);
      bk.razorpayOrderId = 'order_conc_wh_1';
      await store.saveBookingUpdates(bk);

      const whBody = JSON.stringify({
        event: 'payment.captured',
        payload: {
          payment: {
            entity: { id: 'pay_conc_1', order_id: 'order_conc_wh_1', amount: 105000, currency: 'INR', notes: { bookingId: concurrentOrderBookingId } },
          },
        },
      });
      const whSig = crypto.createHmac('sha256', TEST_RZP_WEBHOOK_SECRET).update(whBody).digest('hex');

      const responses = await Promise.all(
        Array.from({ length: 5 }, () =>
          apiReq('/api/payments/webhook', {
            method: 'POST',
            headers: { 'x-razorpay-signature': whSig, 'x-razorpay-event-id': 'evt_concurrent_cap_1' },
            body: whBody,
          })
        )
      );
      assert.strictEqual(responses.filter((r) => r.status === 200 && !r.body.duplicate).length, 1);
      assert.strictEqual(responses.filter((r) => r.status === 200 && r.body.duplicate === true).length, 4);
      assert.strictEqual((await store.getVenueById(createdVenueId)).unpaidCommission, startComm + 50);
    });

    await testCase('T4: Guest booking authorization blocks unauthenticated bookingId access & requires guestAccessToken', async () => {
      const gRes = await apiReq('/api/bookings', {
        method: 'POST',
        headers: { 'x-forwarded-for': '198.51.100.203' },
        body: {
          venueId: createdVenueId,
          sportSlug: 'cricket',
          date: futureDate,
          startHour: 21,
          hours: 1,
          playerName: 'Guest Player',
          playerPhone: '9876543223',
          paymentMethod: 'upi',
        },
      });
      assert.strictEqual(gRes.status, 201);
      const guestBookingId = gRes.body.data.id;
      const guestToken = gRes.body.data.guestAccessToken;
      assert.ok(typeof guestToken === 'string' && guestToken.length >= 64);
      assert.strictEqual(gRes.body.data.guestAccessTokenHash, undefined);

      // Without guestAccessToken or with forged token -> 403
      const noTokenOrder = await apiReq('/api/payments/create-order', {
        method: 'POST',
        headers: { 'x-forwarded-for': '198.51.100.203' },
        body: { bookingId: guestBookingId },
      });
      assert.strictEqual(noTokenOrder.status, 403);

      const badTokenUpi = await apiReq('/api/payments/submit-upi', {
        method: 'POST',
        headers: { 'x-forwarded-for': '198.51.100.203', 'X-Booking-Access-Token': 'wrong_token_0000000000000000000000000' },
        body: { bookingId: guestBookingId, utrNumber: 'UTR555666777888' },
      });
      assert.strictEqual(badTokenUpi.status, 403);

      // Valid guestAccessToken succeeds
      const okGuestUpi = await apiReq('/api/payments/submit-upi', {
        method: 'POST',
        headers: { 'x-forwarded-for': '198.51.100.203', 'X-Booking-Access-Token': guestToken },
        body: { bookingId: guestBookingId, utrNumber: 'UTR555666777888' },
      });
      assert.strictEqual(okGuestUpi.status, 200);
      assert.strictEqual(okGuestUpi.body.data.paymentStatus, 'pending_verification');
    });

    await testCase('T5 & T6: Missing/mismatched Razorpay order IDs and payment amount mismatches are rejected', async () => {
      const bRes = await apiReq('/api/bookings', {
        method: 'POST',
        headers: { Authorization: `Bearer ${playerToken}`, 'x-forwarded-for': '198.51.100.204' },
        body: {
          venueId: createdVenueId,
          sportSlug: 'cricket',
          date: futureDate,
          startHour: 7,
          hours: 1,
          playerName: 'Order Check Player',
          playerPhone: '9876543224',
          paymentMethod: 'razorpay',
        },
      });
      assert.strictEqual(bRes.status, 201);
      const bId = bRes.body.data.id;

      // 1) Missing stored order ID -> 400
      const fakeOrderId = 'order_unassociated_1';
      const sigUnassoc = crypto.createHmac('sha256', TEST_RZP_SECRET).update(`${fakeOrderId}|pay_u1`).digest('hex');
      const missOrderRes = await apiReq('/api/payments/verify', {
        method: 'POST',
        headers: { Authorization: `Bearer ${playerToken}`, 'x-forwarded-for': '198.51.100.204' },
        body: { bookingId: bId, razorpay_order_id: fakeOrderId, razorpay_payment_id: 'pay_u1', razorpay_signature: sigUnassoc },
      });
      assert.strictEqual(missOrderRes.status, 400);

      // Bind genuine order ID on booking
      const bk = await store.getBookingById(bId);
      bk.razorpayOrderId = 'order_real_777';
      await store.saveBookingUpdates(bk);

      // 2) Mismatched order ID -> 400
      const mismatchOrderRes = await apiReq('/api/payments/verify', {
        method: 'POST',
        headers: { Authorization: `Bearer ${playerToken}`, 'x-forwarded-for': '198.51.100.204' },
        body: { bookingId: bId, razorpay_order_id: 'order_wrong_888', razorpay_payment_id: 'pay_u2', razorpay_signature: sigUnassoc },
      });
      assert.strictEqual(mismatchOrderRes.status, 400);

      // 3) Amount mismatch in verify -> 400
      const sigReal = crypto.createHmac('sha256', TEST_RZP_SECRET).update('order_real_777|pay_u3').digest('hex');
      const amtMismatchRes = await apiReq('/api/payments/verify', {
        method: 'POST',
        headers: { Authorization: `Bearer ${playerToken}`, 'x-forwarded-for': '198.51.100.204' },
        body: { bookingId: bId, razorpay_order_id: 'order_real_777', razorpay_payment_id: 'pay_u3', razorpay_signature: sigReal, amountPaise: 100 },
      });
      assert.strictEqual(amtMismatchRes.status, 400);

      // 4) Amount mismatch in payment.captured webhook -> flagged, NOT paid
      const badWh = JSON.stringify({
        event: 'payment.captured',
        payload: { payment: { entity: { id: 'pay_amt_bad', order_id: 'order_real_777', amount: 100, currency: 'INR', notes: { bookingId: bId } } } },
      });
      const badWhSig = crypto.createHmac('sha256', TEST_RZP_WEBHOOK_SECRET).update(badWh).digest('hex');
      const whResp = await apiReq('/api/payments/webhook', {
        method: 'POST',
        headers: { 'x-razorpay-signature': badWhSig, 'x-razorpay-event-id': 'evt_amt_mismatch_1' },
        body: badWh,
      });
      assert.strictEqual(whResp.status, 200);
      assert.strictEqual(whResp.body.outcome, 'flagged_amount_or_order_mismatch');
      const checkBk = await store.getBookingById(bId);
      assert.strictEqual(checkBk.paymentStatus, 'unpaid');
      assert.strictEqual(checkBk.requiresAdminResolution, true);
    });

    await testCase('T7: Out-of-order delayed failure webhooks do not overwrite confirmed paid or refunded states', async () => {
      // Stale payment.failed on paid concurrentOrderBookingId -> ignored
      const failBody = JSON.stringify({
        event: 'payment.failed',
        payload: { payment: { entity: { id: 'pay_conc_1', order_id: 'order_conc_wh_1', notes: { bookingId: concurrentOrderBookingId } } } },
      });
      const failSig = crypto.createHmac('sha256', TEST_RZP_WEBHOOK_SECRET).update(failBody).digest('hex');
      const fRes = await apiReq('/api/payments/webhook', {
        method: 'POST',
        headers: { 'x-razorpay-signature': failSig, 'x-razorpay-event-id': 'evt_stale_fail_1' },
        body: failBody,
      });
      assert.strictEqual(fRes.status, 200);
      assert.strictEqual(fRes.body.outcome, 'ignored_stale_failure');
      assert.strictEqual((await store.getBookingById(concurrentOrderBookingId)).paymentStatus, 'paid');

      // Stale refund.failed on fully refunded multiPartBookingId -> ignored
      const rFailBody = JSON.stringify({
        event: 'refund.failed',
        payload: { refund: { entity: { id: 'rfnd_stale', notes: { bookingId: multiPartBookingId } } } },
      });
      const rFailSig = crypto.createHmac('sha256', TEST_RZP_WEBHOOK_SECRET).update(rFailBody).digest('hex');
      const rfRes = await apiReq('/api/payments/webhook', {
        method: 'POST',
        headers: { 'x-razorpay-signature': rFailSig, 'x-razorpay-event-id': 'evt_stale_rfail_1' },
        body: rFailBody,
      });
      assert.strictEqual(rfRes.status, 200);
      assert.strictEqual(rfRes.body.outcome, 'ignored_stale_refund_failure');
      assert.strictEqual((await store.getBookingById(multiPartBookingId)).paymentStatus, 'refunded');
    });

    await testCase('T8: Captured payment arriving after hold expiration flags for refund without double booking', async () => {
      const expRes = await apiReq('/api/bookings', {
        method: 'POST',
        headers: { Authorization: `Bearer ${playerToken}`, 'x-forwarded-for': '198.51.100.205' },
        body: {
          venueId: createdVenueId,
          sportSlug: 'cricket',
          date: futureDate,
          startHour: 8,
          hours: 1,
          playerName: 'Expired Capture Player',
          playerPhone: '9876543225',
          paymentMethod: 'razorpay',
        },
      });
      assert.strictEqual(expRes.status, 201);
      const expiredId = expRes.body.data.id;
      const bk = await store.getBookingById(expiredId);
      bk.holdExpiresAt = new Date(Date.now() - 120 * 1000).toISOString();
      bk.razorpayOrderId = 'order_late_exp_8';
      await store.saveBookingUpdates(bk);

      // Legitimate replacement booking takes hour 8 after expiry
      const winRes = await apiReq('/api/bookings', {
        method: 'POST',
        headers: { Authorization: `Bearer ${playerToken}`, 'x-forwarded-for': '198.51.100.206' },
        body: {
          venueId: createdVenueId,
          sportSlug: 'cricket',
          date: futureDate,
          startHour: 8,
          hours: 1,
          playerName: 'Valid Replacement Player',
          playerPhone: '9876543226',
          paymentMethod: 'pay_at_venue',
        },
      });
      assert.strictEqual(winRes.status, 201);

      // Delayed payment.captured arrives for expired hold -> must NOT confirm or double-book
      const lateBody = JSON.stringify({
        event: 'payment.captured',
        payload: { payment: { entity: { id: 'pay_late_8', order_id: 'order_late_exp_8', amount: 105000, currency: 'INR', notes: { bookingId: expiredId } } } },
      });
      const lateSig = crypto.createHmac('sha256', TEST_RZP_WEBHOOK_SECRET).update(lateBody).digest('hex');
      const lRes = await apiReq('/api/payments/webhook', {
        method: 'POST',
        headers: { 'x-razorpay-signature': lateSig, 'x-razorpay-event-id': 'evt_late_capture_8' },
        body: lateBody,
      });
      assert.strictEqual(lRes.status, 200);
      assert.strictEqual(lRes.body.outcome, 'flagged_late_capture_for_refund');
      const refreshedExpired = await store.getBookingById(expiredId);
      assert.strictEqual(refreshedExpired.status, 'expired');
      assert.strictEqual(refreshedExpired.requiresAdminResolution, true);
      assert.strictEqual(refreshedExpired.refundStatus, 'manual_refund_required');
    });

    await testCase('T9: Administrator demotion revokes prior JWTs immediately and removes admin authorization', async () => {
      const admin2 = await store.createUser({
        id: 'usr_test_admin_2',
        name: 'Secondary Admin',
        email: 'admin2@example.com',
        role: 'admin',
        authProvider: 'google',
        googleId: 'gid_admin2_secret_sub',
        emailVerified: true,
        createdAt: new Date().toISOString(),
      });
      const admin2Token = signTestJwt(admin2);

      const preCheck = await apiReq('/api/admin/overview', { headers: { Authorization: `Bearer ${admin2Token}` } });
      assert.strictEqual(preCheck.status, 200);

      // Ensure iat < tokenValidAfter timestamp delta
      await new Promise((r) => setTimeout(r, 1100));

      const demoteRes = await apiReq(`/api/admin/users/${admin2.id}/role`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${adminToken}` },
        body: { role: 'player' },
      });
      assert.strictEqual(demoteRes.status, 200);

      // Old token rejected (401 revoked by tokenValidAfter)
      const oldTokAdmin = await apiReq('/api/admin/overview', { headers: { Authorization: `Bearer ${admin2Token}` } });
      assert.strictEqual(oldTokAdmin.status, 401);

      // Even newly issued token after demotion must be blocked (403)
      const freshDemotedToken = signTestJwt({ ...admin2, role: 'player' });
      const newTokAdmin = await apiReq('/api/admin/overview', { headers: { Authorization: `Bearer ${freshDemotedToken}` } });
      assert.strictEqual(newTokAdmin.status, 403);
    });

    await testCase('T10 & T11: Encrypted full recovery backup preserves unmasked KYC, Google IDs & revoked tokens after restoration', async () => {
      // Logout a session token so its JTI is revoked
      const victimToken = signTestJwt(playerUser);
      const out = await apiReq('/api/auth/logout', { method: 'POST', headers: { Authorization: `Bearer ${victimToken}` } });
      assert.strictEqual(out.status, 200);
      assert.strictEqual((await apiReq('/api/auth/me', { headers: { Authorization: `Bearer ${victimToken}` } })).status, 401);

      // Non-admin blocked from full recovery endpoints
      const ownerBlocked = await apiReq('/api/admin/recovery/backup', { headers: { Authorization: `Bearer ${owner1Token}` } });
      assert.strictEqual(ownerBlocked.status, 403);

      // Admin exports encrypted AES-256-GCM recovery archive
      const encRes = await apiReq('/api/admin/recovery/backup', { headers: { Authorization: `Bearer ${adminToken}` } });
      assert.strictEqual(encRes.status, 200);
      const envelope = encRes.body.data;
      assert.strictEqual(envelope.format, 'bmg-recovery-aes256gcm-v1');
      assert.ok(typeof envelope.ciphertext === 'string' && !envelope.ciphertext.includes('EB-778899'));

      // Tampered archive rejected (400)
      const tampered = { ...envelope, ciphertext: envelope.ciphertext.slice(0, -4) + 'AAAA' };
      const badRestore = await apiReq('/api/admin/recovery/restore', {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` },
        body: { envelope: tampered },
      });
      assert.strictEqual(badRestore.status, 400);

      // Simulate catastrophic deletion then restore full encrypted recovery archive
      await store.deleteVenueByAdmin(createdVenueId);
      assert.strictEqual((await store.getVenueById(createdVenueId)), undefined);

      const okRestore = await apiReq('/api/admin/recovery/restore', {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` },
        body: { envelope },
      });
      assert.strictEqual(okRestore.status, 200);

      // Unmasked KYC & Google ID restored cleanly
      const restoredVenue = await store.getVenueById(createdVenueId);
      assert.strictEqual(restoredVenue.governmentIdNumber, 'EB-778899');
      const restoredAdmin2 = await store.findUserById('usr_test_admin_2');
      assert.strictEqual(restoredAdmin2.googleId, 'gid_admin2_secret_sub');

      // Revoked token MUST remain rejected after restoration (T11)
      const postRestoreRevokedCheck = await apiReq('/api/auth/me', { headers: { Authorization: `Bearer ${victimToken}` } });
      assert.strictEqual(postRestoreRevokedCheck.status, 401);
    });

    // =====================================================
    // TARGETED REFUND ACCOUNTING, CONCURRENCY & WEBHOOK SUITE (R1 - R11)
    // =====================================================
    const { setRazorpayRequestHandlerForTests } = require('../dist/controllers/payments.controller.js');
    let refundHourCursor = 9;
    let refundCounter = 0;

    async function createPaidRazorpayBooking(amount = 100, commission = 5) {
      refundCounter++;
      const hour = refundHourCursor++;
      const futureDayOffset = 4 + Math.floor(hour / 12);
      const safeDate = getFutureIstDate(futureDayOffset);
      const safeHour = 6 + (hour % 12);

      const res = await store.createBookingAtomic(createdVenueId, (venue) => ({
        id: `bkg_rfnd_${Date.now()}_${refundCounter}`,
        bookingRef: `RFND-${100000 + refundCounter}`,
        userId: playerUser.id,
        userEmail: playerUser.email,
        venueId: venue.id,
        venueName: venue.name,
        venueArea: venue.area,
        sportSlug: 'cricket',
        sportName: 'Cricket',
        date: safeDate,
        startHour: safeHour,
        endHour: safeHour + 1,
        hours: 1,
        playerName: `Refund Test ${refundCounter}`,
        playerPhone: '9876543210',
        playersCount: 2,
        baseAmount: amount - commission,
        platformCommission: commission,
        amount,
        turfEarnings: amount - commission,
        status: 'confirmed',
        paymentStatus: 'unpaid',
        paymentMethod: 'razorpay',
        razorpayOrderId: `order_rfnd_${refundCounter}`,
        razorpayOrderAmountPaise: Math.round(amount * 100),
        razorpayCurrency: 'INR',
        razorpayPaymentId: `pay_rfnd_${refundCounter}`,
        refundStatus: 'none',
        commissionSettled: false,
        createdAt: new Date().toISOString(),
      }));
      assert.strictEqual(res.ok, true, `Setup failed: ${res.error}`);
      await store.updateBookingStatus(res.booking.id, 'confirmed', 'paid', 'test_setup');
      return store.getBookingById(res.booking.id);
    }

    function sendRefundWebhook(eventType, entity, eventId) {
      const body = JSON.stringify({
        event: eventType,
        payload: { refund: { entity } },
      });
      const sig = crypto.createHmac('sha256', TEST_RZP_WEBHOOK_SECRET).update(body).digest('hex');
      return apiReq('/api/payments/webhook', {
        method: 'POST',
        headers: { 'x-razorpay-signature': sig, 'x-razorpay-event-id': eventId },
        body,
      });
    }

    let r1Booking = null;

    await testCase('R1: ₹100 booking with ₹30 pending refund keeps confirmed refundAmount at 0 & commission unreversed', async () => {
      const startComm = (await store.getVenueById(createdVenueId)).unpaidCommission;
      r1Booking = await createPaidRazorpayBooking(100, 5);
      assert.strictEqual((await store.getVenueById(createdVenueId)).unpaidCommission, startComm + 5);

      setRazorpayRequestHandlerForTests(async () => ({
        ok: true,
        status: 200,
        data: { id: 'rfnd_r1_pending_30', status: 'pending', amount: 3000, currency: 'INR' },
      }));

      try {
        const res = await apiReq('/api/payments/refund', {
          method: 'POST',
          headers: { Authorization: `Bearer ${owner1Token}`, 'Idempotency-Key': 'idem_r1_30', 'x-forwarded-for': '198.51.100.211' },
          body: { bookingId: r1Booking.id, amount: 30 },
        });
        assert.strictEqual(res.status, 202);
        const bk = res.body.data;
        assert.strictEqual(bk.refundStatus, 'refund_initiated');
        assert.strictEqual(bk.paymentStatus, 'paid');
        assert.strictEqual(bk.requestedRefundAmount, 30);
        assert.strictEqual(bk.pendingRefundAmount, 30);
        assert.strictEqual(bk.failedRefundAmount, 0);
        assert.strictEqual(bk.refundAmount || 0, 0);
        assert.strictEqual((await store.getVenueById(createdVenueId)).unpaidCommission, startComm + 5);
      } finally {
        setRazorpayRequestHandlerForTests(null);
      }
    });

    await testCase('R2 & R3: Pending ₹30 refund subsequently processed does not double-count, and duplicate webhooks dedup cleanly', async () => {
      const beforeComm = (await store.getVenueById(createdVenueId)).unpaidCommission;

      const wh1 = await sendRefundWebhook(
        'refund.processed',
        {
          id: 'rfnd_r1_pending_30',
          payment_id: r1Booking.razorpayPaymentId,
          amount: 3000,
          currency: 'INR',
          notes: { bookingId: r1Booking.id },
        },
        'evt_r2_proc_1'
      );
      assert.strictEqual(wh1.status, 200);
      assert.strictEqual(wh1.body.outcome, 'refunded_partial');

      const after1 = await store.getBookingById(r1Booking.id);
      assert.strictEqual(after1.refundAmount, 30); // Strictly ₹30, NEVER ₹60!
      assert.strictEqual(after1.pendingRefundAmount, 0);
      assert.strictEqual(after1.requestedRefundAmount, 30);
      assert.strictEqual(after1.failedRefundAmount, 0);
      assert.strictEqual(after1.paymentStatus, 'paid');
      assert.strictEqual(after1.commissionReversed, 1.5);
      assert.strictEqual((await store.getVenueById(createdVenueId)).unpaidCommission, beforeComm - 1.5);

      // Duplicate delivery with SAME event ID
      const whDupEvent = await sendRefundWebhook(
        'refund.processed',
        {
          id: 'rfnd_r1_pending_30',
          payment_id: r1Booking.razorpayPaymentId,
          amount: 3000,
          currency: 'INR',
          notes: { bookingId: r1Booking.id },
        },
        'evt_r2_proc_1'
      );
      assert.strictEqual(whDupEvent.status, 200);
      assert.strictEqual(whDupEvent.body.duplicate, true);

      // Duplicate delivery with DIFFERENT event ID but SAME refund ID
      const whDupRefundId = await sendRefundWebhook(
        'refund.processed',
        {
          id: 'rfnd_r1_pending_30',
          payment_id: r1Booking.razorpayPaymentId,
          amount: 3000,
          currency: 'INR',
          notes: { bookingId: r1Booking.id },
        },
        'evt_r3_retry_diff_evt'
      );
      assert.strictEqual(whDupRefundId.status, 200);
      assert.strictEqual(whDupRefundId.body.outcome, 'ignored_duplicate_refund_id');

      const afterDup = await store.getBookingById(r1Booking.id);
      assert.strictEqual(afterDup.refundAmount, 30);
      assert.strictEqual(afterDup.commissionReversed, 1.5);
      assert.strictEqual((await store.getVenueById(createdVenueId)).unpaidCommission, beforeComm - 1.5);
    });

    await testCase('R4: Failed ₹30 refund releases pending reservation so a new refund request succeeds', async () => {
      const startComm = (await store.getVenueById(createdVenueId)).unpaidCommission;
      const bk4 = await createPaidRazorpayBooking(100, 5);

      setRazorpayRequestHandlerForTests(async () => ({
        ok: true,
        status: 200,
        data: { id: 'rfnd_r4_will_fail', status: 'pending', amount: 3000, currency: 'INR' },
      }));

      try {
        const initRes = await apiReq('/api/payments/refund', {
          method: 'POST',
          headers: { Authorization: `Bearer ${owner1Token}`, 'Idempotency-Key': 'idem_r4_fail', 'x-forwarded-for': '198.51.100.214' },
          body: { bookingId: bk4.id, amount: 30 },
        });
        assert.strictEqual(initRes.status, 202);
        assert.strictEqual(initRes.body.data.pendingRefundAmount, 30);

        // Provider reports refund.failed -> releases reservation
        const failWh = await sendRefundWebhook(
          'refund.failed',
          {
            id: 'rfnd_r4_will_fail',
            payment_id: bk4.razorpayPaymentId,
            amount: 3000,
            currency: 'INR',
            notes: { bookingId: bk4.id },
          },
          'evt_r4_failed'
        );
        assert.strictEqual(failWh.status, 200);
        assert.strictEqual(failWh.body.outcome, 'refund_failed_released');

        const afterFail = await store.getBookingById(bk4.id);
        assert.strictEqual(afterFail.pendingRefundAmount, 0);
        assert.strictEqual(afterFail.failedRefundAmount, 30);
        assert.strictEqual(afterFail.refundAmount || 0, 0);
        assert.strictEqual((await store.getVenueById(createdVenueId)).unpaidCommission, startComm + 5);

        // New refund request for ₹100 now succeeds because failed ₹30 reservation was released
        setRazorpayRequestHandlerForTests(async () => ({
          ok: true,
          status: 200,
          data: { id: 'rfnd_r4_retry_ok_100', status: 'processed', amount: 10000, currency: 'INR' },
        }));
        const okRes = await apiReq('/api/payments/refund', {
          method: 'POST',
          headers: { Authorization: `Bearer ${owner1Token}`, 'Idempotency-Key': 'idem_r4_retry_new', 'x-forwarded-for': '198.51.100.214' },
          body: { bookingId: bk4.id, amount: 100 },
        });
        assert.strictEqual(okRes.status, 200);
        assert.strictEqual(okRes.body.data.refundAmount, 100);
        assert.strictEqual(okRes.body.data.pendingRefundAmount, 0);
        assert.strictEqual(okRes.body.data.failedRefundAmount, 30);
        assert.strictEqual(okRes.body.data.paymentStatus, 'refunded');
        assert.strictEqual((await store.getVenueById(createdVenueId)).unpaidCommission, startComm);
      } finally {
        setRazorpayRequestHandlerForTests(null);
      }
    });

    await testCase('R5: Two simultaneous ₹60 refund requests against ₹100 booking allow strictly 1 reservation & reject the 2nd', async () => {
      const bk5 = await createPaidRazorpayBooking(100, 5);
      let rzpPostCalls = 0;

      setRazorpayRequestHandlerForTests(async (_p, method) => {
        if (method === 'POST') rzpPostCalls++;
        await new Promise((r) => setTimeout(r, 80));
        return {
          ok: true,
          status: 200,
          data: { id: `rfnd_r5_conc_${rzpPostCalls}`, status: 'pending', amount: 6000, currency: 'INR' },
        };
      });

      try {
        const [res1, res2] = await Promise.all([
          apiReq('/api/payments/refund', {
            method: 'POST',
            headers: { Authorization: `Bearer ${owner1Token}`, 'Idempotency-Key': 'idem_r5_a', 'x-forwarded-for': '198.51.100.215' },
            body: { bookingId: bk5.id, amount: 60 },
          }),
          apiReq('/api/payments/refund', {
            method: 'POST',
            headers: { Authorization: `Bearer ${owner1Token}`, 'Idempotency-Key': 'idem_r5_b', 'x-forwarded-for': '198.51.100.215' },
            body: { bookingId: bk5.id, amount: 60 },
          }),
        ]);

        const statuses = [res1.status, res2.status].sort((a, b) => a - b);
        assert.deepStrictEqual(statuses, [202, 409], `Expected [202, 409] but got ${JSON.stringify(statuses)}`);
        assert.strictEqual(rzpPostCalls, 1, 'Razorpay refund API must be invoked strictly once');

        const after5 = await store.getBookingById(bk5.id);
        assert.strictEqual(after5.pendingRefundAmount, 60);
        assert.strictEqual(after5.refundAmount || 0, 0);
      } finally {
        setRazorpayRequestHandlerForTests(null);
      }
    });

    await testCase('R6: Two separate successful partial refunds (₹40 + ₹60) settle booking completely', async () => {
      const startComm = (await store.getVenueById(createdVenueId)).unpaidCommission;
      const bk6 = await createPaidRazorpayBooking(100, 5);

      try {
        setRazorpayRequestHandlerForTests(async () => ({
          ok: true,
          status: 200,
          data: { id: 'rfnd_r6_part1', status: 'processed', amount: 4000, currency: 'INR' },
        }));
        const p1 = await apiReq('/api/payments/refund', {
          method: 'POST',
          headers: { Authorization: `Bearer ${owner1Token}`, 'Idempotency-Key': 'idem_r6_1', 'x-forwarded-for': '198.51.100.216' },
          body: { bookingId: bk6.id, amount: 40 },
        });
        assert.strictEqual(p1.status, 200);
        assert.strictEqual(p1.body.data.refundAmount, 40);
        assert.strictEqual(p1.body.data.pendingRefundAmount, 0);
        assert.strictEqual(p1.body.data.paymentStatus, 'paid');
        assert.strictEqual((await store.getVenueById(createdVenueId)).unpaidCommission, startComm + 3);

        setRazorpayRequestHandlerForTests(async () => ({
          ok: true,
          status: 200,
          data: { id: 'rfnd_r6_part2', status: 'processed', amount: 6000, currency: 'INR' },
        }));
        const p2 = await apiReq('/api/payments/refund', {
          method: 'POST',
          headers: { Authorization: `Bearer ${owner1Token}`, 'Idempotency-Key': 'idem_r6_2', 'x-forwarded-for': '198.51.100.216' },
          body: { bookingId: bk6.id, amount: 60 },
        });
        assert.strictEqual(p2.status, 200);
        assert.strictEqual(p2.body.data.refundAmount, 100);
        assert.strictEqual(p2.body.data.pendingRefundAmount, 0);
        assert.strictEqual(p2.body.data.paymentStatus, 'refunded');
        assert.strictEqual(p2.body.data.status, 'cancelled');
        assert.strictEqual((await store.getVenueById(createdVenueId)).unpaidCommission, startComm);
      } finally {
        setRazorpayRequestHandlerForTests(null);
      }
    });

    await testCase('R7 & R8: Webhook with wrong payment_id or amount exceeding remaining balance flags admin without silent capping', async () => {
      const startComm = (await store.getVenueById(createdVenueId)).unpaidCommission;
      const bk78 = await createPaidRazorpayBooking(100, 5);

      try {
        // Apply legitimate ₹40 partial refund -> ₹60 remaining
        setRazorpayRequestHandlerForTests(async () => ({
          ok: true,
          status: 200,
          data: { id: 'rfnd_r78_40', status: 'processed', amount: 4000, currency: 'INR' },
        }));
        const p1 = await apiReq('/api/payments/refund', {
          method: 'POST',
          headers: { Authorization: `Bearer ${owner1Token}`, 'Idempotency-Key': 'idem_r78_40', 'x-forwarded-for': '198.51.100.217' },
          body: { bookingId: bk78.id, amount: 40 },
        });
        assert.strictEqual(p1.status, 200);

        // Wrong payment_id in refund.processed webhook -> flagged, NOT refunded
        const wrongPayWh = await sendRefundWebhook(
          'refund.processed',
          {
            id: 'rfnd_r7_wrong_pay',
            payment_id: 'pay_completely_wrong_999',
            amount: 2000,
            currency: 'INR',
            notes: { bookingId: bk78.id },
          },
          'evt_r7_wrong_pay'
        );
        assert.strictEqual(wrongPayWh.status, 200);
        assert.strictEqual(wrongPayWh.body.outcome, 'flagged_refund_payment_mismatch');

        // Clear flag cleanly and test amount exceeding remaining ₹60 balance (webhook sends ₹70)
        const preR8 = await store.getBookingById(bk78.id);
        assert.strictEqual(preR8.requiresAdminResolution, true);
        assert.strictEqual(preR8.refundAmount, 40);
        preR8.requiresAdminResolution = false;
        preR8.resolutionNote = undefined;
        await store.saveBookingUpdates(preR8);

        const overWh = await sendRefundWebhook(
          'refund.processed',
          {
            id: 'rfnd_r8_over_70',
            payment_id: bk78.razorpayPaymentId,
            amount: 7000,
            currency: 'INR',
            notes: { bookingId: bk78.id },
          },
          'evt_r8_over_70'
        );
        assert.strictEqual(overWh.status, 200);
        assert.strictEqual(overWh.body.outcome, 'flagged_refund_amount_exceeds_balance');

        const afterR8 = await store.getBookingById(bk78.id);
        assert.strictEqual(afterR8.requiresAdminResolution, true);
        assert.strictEqual(afterR8.refundAmount, 40); // MUST NOT cap ₹70 to ₹60 or set ₹100!
        assert.strictEqual((await store.getVenueById(createdVenueId)).unpaidCommission, startComm + 3);
      } finally {
        setRazorpayRequestHandlerForTests(null);
      }
    });

    await testCase('R9: Network timeout during refund initiation holds reservation, makes retries idempotent without duplicate POST, and reconciles cleanly', async () => {
      const bk9 = await createPaidRazorpayBooking(100, 5);
      let postCalls = 0;
      let getCalls = 0;
      let capturedReqId = '';

      setRazorpayRequestHandlerForTests(async (reqPath, method, _k, _s, payload) => {
        if (method === 'POST') {
          postCalls++;
          capturedReqId = payload?.notes?.refundRequestId || '';
          return {
            ok: false,
            status: 504,
            timedOut: true,
            definitiveFailure: false,
            error: 'ETIMEDOUT reaching api.razorpay.com',
          };
        }
        getCalls++;
        if (getCalls === 1) {
          return { ok: true, status: 200, data: { items: [] } };
        }
        return {
          ok: true,
          status: 200,
          data: {
            items: [
              {
                id: 'rfnd_r9_reconciled_30',
                status: 'processed',
                amount: 3000,
                currency: 'INR',
                notes: { refundRequestId: capturedReqId },
              },
            ],
          },
        };
      });

      try {
        // 1) Initial request times out -> 504, reservation held in pendingRefundAmount
        const t1 = await apiReq('/api/payments/refund', {
          method: 'POST',
          headers: { Authorization: `Bearer ${owner1Token}`, 'Idempotency-Key': 'idem_r9_timeout', 'x-forwarded-for': '198.51.100.219' },
          body: { bookingId: bk9.id, amount: 30 },
        });
        assert.strictEqual(t1.status, 504);
        assert.strictEqual(postCalls, 1);
        assert.strictEqual(t1.body.data.pendingRefundAmount, 30);
        assert.strictEqual(t1.body.data.refundAmount || 0, 0);
        assert.strictEqual(t1.body.data.requiresAdminResolution, true);

        // 2) First retry with SAME idempotency key performs GET lookup only (NO second POST!)
        const t2 = await apiReq('/api/payments/refund', {
          method: 'POST',
          headers: { Authorization: `Bearer ${owner1Token}`, 'Idempotency-Key': 'idem_r9_timeout', 'x-forwarded-for': '198.51.100.219' },
          body: { bookingId: bk9.id, amount: 30 },
        });
        assert.strictEqual(t2.status, 504);
        assert.strictEqual(postCalls, 1, 'Retry after timeout must NEVER issue a second POST /refund');
        assert.strictEqual(getCalls, 1);

        // Even another request trying to use more than remaining ₹70 is blocked by held timeout reservation
        const overWhileTimeout = await apiReq('/api/payments/refund', {
          method: 'POST',
          headers: { Authorization: `Bearer ${owner1Token}`, 'Idempotency-Key': 'idem_r9_other', 'x-forwarded-for': '198.51.100.219' },
          body: { bookingId: bk9.id, amount: 80 },
        });
        assert.strictEqual(overWhileTimeout.status, 409);
        assert.strictEqual(postCalls, 1);

        // 3) Next idempotent retry discovers Razorpay actually processed the timed-out request & reconciles ONCE
        const t3 = await apiReq('/api/payments/refund', {
          method: 'POST',
          headers: { Authorization: `Bearer ${owner1Token}`, 'Idempotency-Key': 'idem_r9_timeout', 'x-forwarded-for': '198.51.100.219' },
          body: { bookingId: bk9.id, amount: 30 },
        });
        assert.strictEqual(t3.status, 200);
        assert.strictEqual(postCalls, 1);
        assert.strictEqual(t3.body.data.pendingRefundAmount, 0);
        assert.strictEqual(t3.body.data.refundAmount, 30);
      } finally {
        setRazorpayRequestHandlerForTests(null);
      }
    });

    await testCase('R10: Commission reversal across multiple partial refunds clears exact 5% balance cleanly', async () => {
      const startComm = (await store.getVenueById(createdVenueId)).unpaidCommission;
      // ₹1000 base + ₹50 (5%) commission = ₹1050 paid booking
      const bk10 = await createPaidRazorpayBooking(1050, 50);
      assert.strictEqual((await store.getVenueById(createdVenueId)).unpaidCommission, startComm + 50);

      try {
        // 20% refund = ₹210 -> reverses ₹10 commission
        setRazorpayRequestHandlerForTests(async () => ({
          ok: true,
          status: 200,
          data: { id: 'rfnd_r10_1', status: 'processed', amount: 21000, currency: 'INR' },
        }));
        const p1 = await apiReq('/api/payments/refund', {
          method: 'POST',
          headers: { Authorization: `Bearer ${owner1Token}`, 'Idempotency-Key': 'idem_r10_1', 'x-forwarded-for': '198.51.100.220' },
          body: { bookingId: bk10.id, amount: 210 },
        });
        assert.strictEqual(p1.status, 200);
        assert.strictEqual(p1.body.data.commissionReversed, 10);
        assert.strictEqual((await store.getVenueById(createdVenueId)).unpaidCommission, startComm + 40);

        // 30% refund = ₹315 -> reverses ₹15 commission (total ₹25 reversed)
        setRazorpayRequestHandlerForTests(async () => ({
          ok: true,
          status: 200,
          data: { id: 'rfnd_r10_2', status: 'processed', amount: 31500, currency: 'INR' },
        }));
        const p2 = await apiReq('/api/payments/refund', {
          method: 'POST',
          headers: { Authorization: `Bearer ${owner1Token}`, 'Idempotency-Key': 'idem_r10_2', 'x-forwarded-for': '198.51.100.220' },
          body: { bookingId: bk10.id, amount: 315 },
        });
        assert.strictEqual(p2.status, 200);
        assert.strictEqual(p2.body.data.commissionReversed, 25);
        assert.strictEqual((await store.getVenueById(createdVenueId)).unpaidCommission, startComm + 25);

        // Final 50% refund = ₹525 -> reverses remaining ₹25 (total ₹50 reversed, exact ₹0 net accrual left)
        setRazorpayRequestHandlerForTests(async () => ({
          ok: true,
          status: 200,
          data: { id: 'rfnd_r10_3', status: 'processed', amount: 52500, currency: 'INR' },
        }));
        const p3 = await apiReq('/api/payments/refund', {
          method: 'POST',
          headers: { Authorization: `Bearer ${owner1Token}`, 'Idempotency-Key': 'idem_r10_3', 'x-forwarded-for': '198.51.100.220' },
          body: { bookingId: bk10.id, amount: 525 },
        });
        assert.strictEqual(p3.status, 200);
        assert.strictEqual(p3.body.data.commissionReversed, 50);
        assert.strictEqual(p3.body.data.refundAmount, 1050);
        assert.strictEqual((await store.getVenueById(createdVenueId)).unpaidCommission, startComm);
      } finally {
        setRazorpayRequestHandlerForTests(null);
      }
    });

    await testCase('R11: PostgresStore transactional SELECT FOR UPDATE refund reservation & finalization logic', async () => {
      const { PostgresStore } = require('../dist/db/postgresStore.js');
      const pgStore = new PostgresStore('postgresql://localhost:5432/book_my_game_unit');

      // Minimal stateful mock pg.Pool verifying PostgresStore SQL statements & row-level lock sequence cleanly
      const bookingRow = {
        id: 'bkg_pg_unit_1',
        booking_ref: 'BMG-PG001',
        user_id: playerUser.id,
        user_email: playerUser.email,
        venue_id: createdVenueId,
        venue_name: 'PG Unit Arena',
        venue_area: 'Kurnool',
        sport_slug: 'cricket',
        sport_name: 'Cricket',
        booking_date: '2026-12-20',
        start_hour: 10,
        end_hour: 11,
        hours: 1,
        player_name: 'PG Player',
        player_phone: '9876543210',
        players_count: 2,
        base_amount: 95,
        platform_commission: 5,
        amount: 100,
        turf_earnings: 95,
        status: 'confirmed',
        payment_status: 'paid',
        payment_method: 'razorpay',
        razorpay_payment_id: 'pay_pg_unit_1',
        processed_refund_ids: [],
        refund_status: 'none',
        requested_refund_amount: 0,
        pending_refund_amount: 0,
        failed_refund_amount: 0,
        refund_requests: [],
        refund_amount: null,
        commission_reversed: 0,
        requires_admin_resolution: false,
        commission_settled: false,
        is_owner_blocked: false,
        created_at: new Date().toISOString(),
      };
      const executedSql = [];
      let lockQueue = Promise.resolve();

      pgStore.pool = {
        connect: async () => {
          let unlock = () => {};
          const waitPrev = lockQueue;
          lockQueue = new Promise((res) => { unlock = res; });
          await waitPrev;
          return {
            query: async (sql, params = []) => {
              executedSql.push(sql.replace(/\s+/g, ' ').trim());
              if (sql.includes('SELECT * FROM bookings WHERE id = $1 FOR UPDATE')) {
                return { rowCount: 1, rows: [{ ...bookingRow }] };
              }
              if (sql.includes('SET refund_status = $2')) {
                bookingRow.refund_status = params[1];
                bookingRow.requested_refund_amount = params[2];
                bookingRow.pending_refund_amount = params[3];
                bookingRow.failed_refund_amount = params[4];
                bookingRow.refund_requests = JSON.parse(params[5]);
                return { rowCount: 1, rows: [{ ...bookingRow }] };
              }
              if (sql.includes('FROM commission_ledger')) {
                return { rowCount: 0, rows: [] };
              }
              if (sql.includes('UPDATE bookings SET')) {
                bookingRow.status = params[1];
                bookingRow.payment_status = params[2];
                bookingRow.refund_status = params[4];
                if (sql.includes('manual_refund_confirmed_by')) {
                  bookingRow.requested_refund_amount = params[5];
                  bookingRow.pending_refund_amount = params[6];
                  bookingRow.failed_refund_amount = params[7];
                  bookingRow.refund_requests = JSON.parse(params[8]);
                  bookingRow.refund_amount = params[9];
                  bookingRow.manual_refund_confirmed_by = params[11];
                  bookingRow.manual_refund_confirmed_at = params[12];
                } else {
                  bookingRow.razorpay_refund_id = params[5];
                  bookingRow.processed_refund_ids = JSON.parse(params[6]);
                  bookingRow.requested_refund_amount = params[7];
                  bookingRow.pending_refund_amount = params[8];
                  bookingRow.failed_refund_amount = params[9];
                  bookingRow.refund_requests = JSON.parse(params[10]);
                  bookingRow.refund_amount = params[11];
                }
                return { rowCount: 1, rows: [{ ...bookingRow }] };
              }
              if (sql.includes('INSERT INTO manual_refund_audits')) {
                return {
                  rowCount: 1,
                  rows: [{
                    id: params[0],
                    booking_id: params[1],
                    refund_request_id: params[2],
                    refund_amount: params[3],
                    payment_method: params[4],
                    reference: params[5],
                    confirmed_by: params[6],
                    confirmed_at: params[7],
                    previous_refund_status: params[8],
                    resulting_refund_status: params[9],
                  }],
                };
              }
              return { rowCount: 0, rows: [] };
            },
            release: () => unlock(),
          };
        },
        end: async () => {},
      };

      const [rA, rB] = await Promise.all([
        pgStore.reserveRefundRequest({ bookingId: 'bkg_pg_unit_1', actorId: owner1User.id, requestedAmount: 60 }),
        pgStore.reserveRefundRequest({ bookingId: 'bkg_pg_unit_1', actorId: owner1User.id, requestedAmount: 60 }),
      ]);
      const okCount = [rA, rB].filter((r) => r.ok).length;
      assert.strictEqual(okCount, 1, 'PostgresStore FOR UPDATE serialization must allow only 1 ₹60 reservation');
      assert.ok(executedSql.some((q) => q.includes('SELECT * FROM bookings WHERE id = $1 FOR UPDATE')));
      assert.strictEqual(bookingRow.pending_refund_amount, 60);

      const winner = rA.ok ? rA : rB;
      const donePg = await pgStore.finalizeRefundRequest({
        bookingId: 'bkg_pg_unit_1',
        requestId: winner.refundRequest.requestId,
        razorpayRefundId: 'rfnd_pg_60',
        confirmedAmount: 60,
        outcome: 'processed',
        actorId: 'razorpay_webhook',
      });
      assert.strictEqual(donePg.refundAmount, 60);
      assert.strictEqual(donePg.pendingRefundAmount, 0);

      // Reserve remaining ₹40 as manual_pending and verify same-transaction confirmManualRefund + audit insert
      const rManPg = await pgStore.reserveRefundRequest({
        bookingId: 'bkg_pg_unit_1',
        actorId: owner1User.id,
        requestedAmount: 40,
      });
      assert.strictEqual(rManPg.ok, true);
      await pgStore.finalizeRefundRequest({
        bookingId: 'bkg_pg_unit_1',
        requestId: rManPg.refundRequest.requestId,
        outcome: 'manual_required',
        actorId: owner1User.id,
      });
      const pgConfirmRes = await pgStore.confirmManualRefund({
        bookingId: 'bkg_pg_unit_1',
        actorId: adminUser.id,
        requestId: rManPg.refundRequest.requestId,
        reference: '  PG-CASH-001  ',
      });
      assert.strictEqual(pgConfirmRes.ok, true);
      assert.strictEqual(pgConfirmRes.auditRecord.reference, 'PG-CASH-001');
      assert.strictEqual(pgConfirmRes.auditRecord.refundRequestId, rManPg.refundRequest.requestId);
      assert.strictEqual(pgConfirmRes.auditRecord.previousRefundStatus, 'manual_refund_required');
      assert.ok(executedSql.some((q) => q.includes('INSERT INTO manual_refund_audits')));
    });

    // =====================================================
    // MANUAL REFUND ACCOUNTING & IMMEDIATE GATEWAY VALIDATION (M1-M3, G1-G4)
    // =====================================================
    async function createPaidBookingWithMethod(paymentMethod, amount = 100, commission = 5) {
      refundCounter++;
      const hour = refundHourCursor++;
      const futureDayOffset = 4 + Math.floor(hour / 12);
      const safeDate = getFutureIstDate(futureDayOffset);
      const safeHour = 6 + (hour % 12);

      const res = await store.createBookingAtomic(createdVenueId, (venue) => ({
        id: `bkg_man_${Date.now()}_${refundCounter}`,
        bookingRef: `MAN-${100000 + refundCounter}`,
        userId: playerUser.id,
        userEmail: playerUser.email,
        venueId: venue.id,
        venueName: venue.name,
        venueArea: venue.area,
        sportSlug: 'cricket',
        sportName: 'Cricket',
        date: safeDate,
        startHour: safeHour,
        endHour: safeHour + 1,
        hours: 1,
        playerName: `Manual Refund Test ${refundCounter}`,
        playerPhone: '9876543210',
        playersCount: 2,
        baseAmount: amount - commission,
        platformCommission: commission,
        amount,
        turfEarnings: amount - commission,
        status: 'confirmed',
        paymentStatus: 'unpaid',
        paymentMethod,
        ...(paymentMethod === 'razorpay'
          ? {
              razorpayOrderId: `order_man_${refundCounter}`,
              razorpayOrderAmountPaise: Math.round(amount * 100),
              razorpayCurrency: 'INR',
              razorpayPaymentId: `pay_man_${refundCounter}`,
            }
          : paymentMethod === 'upi'
            ? { utrReference: `UTRMAN${100000 + refundCounter}` }
            : {}),
        refundStatus: 'none',
        commissionSettled: false,
        createdAt: new Date().toISOString(),
      }));
      assert.strictEqual(res.ok, true, `Setup failed: ${res.error}`);
      await store.updateBookingStatus(res.booking.id, 'confirmed', 'paid', 'test_setup');
      return store.getBookingById(res.booking.id);
    }

    let upiPendingBk = null;
    let cashPendingBk = null;

    await testCase('M1: UPI, pay_at_venue cash & unconfigured Razorpay refund requests hold manual_pending without increasing refundAmount or reversing commission', async () => {
      const startComm = (await store.getVenueById(createdVenueId)).unpaidCommission;

      // 1) UPI manual refund requested but not confirmed
      upiPendingBk = await createPaidBookingWithMethod('upi', 100, 5);
      const upiInit = await apiReq('/api/payments/refund', {
        method: 'POST',
        headers: { Authorization: `Bearer ${owner1Token}`, 'x-forwarded-for': '198.51.100.231' },
        body: { bookingId: upiPendingBk.id, amount: 100 },
      });
      assert.strictEqual(upiInit.status, 202);
      assert.strictEqual(upiInit.body.data.refundStatus, 'manual_refund_required');
      assert.strictEqual(upiInit.body.data.paymentStatus, 'paid');
      assert.strictEqual(upiInit.body.data.refundAmount || 0, 0);
      assert.strictEqual(upiInit.body.data.pendingRefundAmount, 100);
      assert.strictEqual(upiInit.body.data.commissionReversed || 0, 0);

      // 2) Cash/pay-at-venue manual refund requested but not confirmed
      cashPendingBk = await createPaidBookingWithMethod('pay_at_venue', 100, 5);
      const cashInit = await apiReq('/api/payments/refund', {
        method: 'POST',
        headers: { Authorization: `Bearer ${owner1Token}`, 'x-forwarded-for': '198.51.100.232' },
        body: { bookingId: cashPendingBk.id, amount: 100 },
      });
      assert.strictEqual(cashInit.status, 202);
      assert.strictEqual(cashInit.body.data.refundStatus, 'manual_refund_required');
      assert.strictEqual(cashInit.body.data.paymentStatus, 'paid');
      assert.strictEqual(cashInit.body.data.refundAmount || 0, 0);
      assert.strictEqual(cashInit.body.data.pendingRefundAmount, 100);
      assert.strictEqual(cashInit.body.data.commissionReversed || 0, 0);

      // 3) Razorpay refund when gateway credentials are missing
      const rzpUnconfBk = await createPaidBookingWithMethod('razorpay', 100, 5);
      const savedKey = process.env.RAZORPAY_KEY_ID;
      const savedSecret = process.env.RAZORPAY_KEY_SECRET;
      process.env.RAZORPAY_KEY_ID = '';
      process.env.RAZORPAY_KEY_SECRET = '';
      try {
        const noCredInit = await apiReq('/api/payments/refund', {
          method: 'POST',
          headers: { Authorization: `Bearer ${owner1Token}`, 'x-forwarded-for': '198.51.100.233' },
          body: { bookingId: rzpUnconfBk.id, amount: 100 },
        });
        assert.strictEqual(noCredInit.status, 202);
        assert.strictEqual(noCredInit.body.data.refundStatus, 'manual_refund_required');
        assert.strictEqual(noCredInit.body.data.paymentStatus, 'paid');
        assert.strictEqual(noCredInit.body.data.refundAmount || 0, 0);
        assert.strictEqual(noCredInit.body.data.pendingRefundAmount, 100);
        assert.strictEqual(noCredInit.body.data.commissionReversed || 0, 0);
      } finally {
        process.env.RAZORPAY_KEY_ID = savedKey;
        process.env.RAZORPAY_KEY_SECRET = savedSecret;
      }

      // All 3 bookings accrued ₹5 each = +₹15; ZERO commission reversed before payout confirmation!
      assert.strictEqual((await store.getVenueById(createdVenueId)).unpaidCommission, startComm + 15);
    });

    await testCase('M2: Authorized admin manual refund confirmation, unauthorized owner/player block & duplicate confirmation rejection', async () => {
      const beforeComm = (await store.getVenueById(createdVenueId)).unpaidCommission;

      // Unauthorized: Player blocked (403)
      const playerTry = await apiReq('/api/payments/refund/confirm-manual', {
        method: 'POST',
        headers: { Authorization: `Bearer ${playerToken}`, 'x-forwarded-for': '198.51.100.234' },
        body: { bookingId: upiPendingBk.id, reference: 'UNAUTH-PLAYER' },
      });
      assert.strictEqual(playerTry.status, 403);

      // Unauthorized: Another owner (owner2) blocked from confirming owner1's booking (403)
      const owner2Try = await apiReq('/api/payments/refund/confirm-manual', {
        method: 'POST',
        headers: { Authorization: `Bearer ${owner2Token}`, 'x-forwarded-for': '198.51.100.234' },
        body: { bookingId: upiPendingBk.id, reference: 'UNAUTH-OWNER2' },
      });
      assert.strictEqual(owner2Try.status, 403);
      assert.strictEqual((await store.getVenueById(createdVenueId)).unpaidCommission, beforeComm);

      // Authorized Admin confirms manual UPI payout -> records who/when/amount & reverses commission ONCE
      const adminOk = await apiReq('/api/payments/refund/confirm-manual', {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'x-forwarded-for': '198.51.100.234' },
        body: { bookingId: upiPendingBk.id, amount: 100, reference: 'NEFT-ADMIN-9001' },
      });
      assert.strictEqual(adminOk.status, 200);
      assert.strictEqual(adminOk.body.data.refundStatus, 'refunded');
      assert.strictEqual(adminOk.body.data.paymentStatus, 'refunded');
      assert.strictEqual(adminOk.body.data.refundAmount, 100);
      assert.strictEqual(adminOk.body.data.pendingRefundAmount, 0);
      assert.strictEqual(adminOk.body.data.manualRefundConfirmedBy, adminUser.id);
      assert.ok(adminOk.body.data.manualRefundConfirmedAt);
      assert.strictEqual(adminOk.body.confirmedRequest.confirmedBy, adminUser.id);
      assert.strictEqual(adminOk.body.confirmedRequest.confirmedAmount, 100);
      assert.strictEqual(adminOk.body.data.commissionReversed, 5);
      assert.strictEqual((await store.getVenueById(createdVenueId)).unpaidCommission, beforeComm - 5);

      // Duplicate confirmation blocked (409)
      const dupConfirm = await apiReq('/api/payments/refund/confirm-manual', {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'x-forwarded-for': '198.51.100.234' },
        body: { bookingId: upiPendingBk.id, reference: 'NEFT-DUP-9002' },
      });
      assert.strictEqual(dupConfirm.status, 409);
      assert.strictEqual((await store.getVenueById(createdVenueId)).unpaidCommission, beforeComm - 5);

      // Confirm pending pay_at_venue booking too so cash confirmation works identically
      const cashConfirm = await apiReq('/api/payments/refund/confirm-manual', {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'x-forwarded-for': '198.51.100.234' },
        body: { bookingId: cashPendingBk.id, reference: 'CASH-RECEIPT-77' },
      });
      assert.strictEqual(cashConfirm.status, 200);
      assert.strictEqual(cashConfirm.body.data.refundAmount, 100);
      assert.strictEqual(cashConfirm.body.data.paymentStatus, 'refunded');
      assert.strictEqual((await store.getVenueById(createdVenueId)).unpaidCommission, beforeComm - 10);
    });

    await testCase('M3: Partial manual refund followed by second partial refund confirms independently & reverses commission after each confirmation', async () => {
      const startComm = (await store.getVenueById(createdVenueId)).unpaidCommission;
      const partManualBk = await createPaidBookingWithMethod('pay_at_venue', 100, 5);
      assert.strictEqual((await store.getVenueById(createdVenueId)).unpaidCommission, startComm + 5);

      // Initiate partial #1 (₹40) -> commission stays untouched!
      const p1Init = await apiReq('/api/payments/refund', {
        method: 'POST',
        headers: { Authorization: `Bearer ${owner1Token}`, 'x-forwarded-for': '198.51.100.235' },
        body: { bookingId: partManualBk.id, amount: 40 },
      });
      assert.strictEqual(p1Init.status, 202);
      assert.strictEqual(p1Init.body.data.pendingRefundAmount, 40);
      assert.strictEqual(p1Init.body.data.refundAmount || 0, 0);
      assert.strictEqual((await store.getVenueById(createdVenueId)).unpaidCommission, startComm + 5);

      // Admin confirms partial #1 -> reverses ₹2 commission, paymentStatus still 'paid'
      const p1Confirm = await apiReq('/api/payments/refund/confirm-manual', {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'x-forwarded-for': '198.51.100.235' },
        body: { bookingId: partManualBk.id, amount: 40, reference: 'CASH-PART-40' },
      });
      assert.strictEqual(p1Confirm.status, 200);
      assert.strictEqual(p1Confirm.body.data.refundAmount, 40);
      assert.strictEqual(p1Confirm.body.data.pendingRefundAmount, 0);
      assert.strictEqual(p1Confirm.body.data.paymentStatus, 'paid');
      assert.strictEqual(p1Confirm.body.data.commissionReversed, 2);
      assert.strictEqual((await store.getVenueById(createdVenueId)).unpaidCommission, startComm + 3);

      // Initiate partial #2 (₹60) -> commission stays at +3 until confirmed!
      const p2Init = await apiReq('/api/payments/refund', {
        method: 'POST',
        headers: { Authorization: `Bearer ${owner1Token}`, 'x-forwarded-for': '198.51.100.235' },
        body: { bookingId: partManualBk.id, amount: 60 },
      });
      assert.strictEqual(p2Init.status, 202);
      assert.strictEqual(p2Init.body.data.pendingRefundAmount, 60);
      assert.strictEqual(p2Init.body.data.refundAmount, 40);
      assert.strictEqual((await store.getVenueById(createdVenueId)).unpaidCommission, startComm + 3);

      // Owner confirms partial #2 -> full refund settled, remaining ₹3 reversed
      const p2Confirm = await apiReq('/api/payments/refund/confirm-manual', {
        method: 'POST',
        headers: { Authorization: `Bearer ${owner1Token}`, 'x-forwarded-for': '198.51.100.235' },
        body: { bookingId: partManualBk.id, amount: 60, reference: 'CASH-PART-60' },
      });
      assert.strictEqual(p2Confirm.status, 200);
      assert.strictEqual(p2Confirm.body.data.refundAmount, 100);
      assert.strictEqual(p2Confirm.body.data.pendingRefundAmount, 0);
      assert.strictEqual(p2Confirm.body.data.paymentStatus, 'refunded');
      assert.strictEqual(p2Confirm.body.data.status, 'cancelled');
      assert.strictEqual(p2Confirm.body.data.commissionReversed, 5);
      assert.strictEqual((await store.getVenueById(createdVenueId)).unpaidCommission, startComm);
    });

    await testCase('G1-G4: Immediate Razorpay refund responses reject & hold discrepancies (amount, currency, payment_id), allow webhook reconciliation & accept valid immediate refunds', async () => {
      try {
        // G1: Mismatched amount in immediate 'processed' response (returns ₹99 vs reserved ₹100) + webhook reconciliation
        const startComm1 = (await store.getVenueById(createdVenueId)).unpaidCommission;
        const g1Bk = await createPaidBookingWithMethod('razorpay', 100, 5);
        setRazorpayRequestHandlerForTests(async () => ({
          ok: true,
          status: 200,
          data: { id: 'rfnd_g1_bad_amt', status: 'processed', amount: 9900, currency: 'INR', payment_id: g1Bk.razorpayPaymentId },
        }));
        const g1Res = await apiReq('/api/payments/refund', {
          method: 'POST',
          headers: { Authorization: `Bearer ${owner1Token}`, 'x-forwarded-for': '198.51.100.236' },
          body: { bookingId: g1Bk.id, amount: 100 },
        });
        assert.strictEqual(g1Res.status, 502);
        assert.strictEqual(g1Res.body.data.requiresAdminResolution, true);
        assert.strictEqual(g1Res.body.data.pendingRefundAmount, 100);
        assert.strictEqual(g1Res.body.data.refundAmount || 0, 0);
        assert.strictEqual(g1Res.body.data.commissionReversed || 0, 0);
        assert.strictEqual((await store.getVenueById(createdVenueId)).unpaidCommission, startComm1 + 5);

        // Verified webhook subsequently reconciles the held discrepancy cleanly
        const g1Wh = await sendRefundWebhook(
          'refund.processed',
          {
            id: 'rfnd_g1_bad_amt',
            payment_id: g1Bk.razorpayPaymentId,
            amount: 10000,
            currency: 'INR',
            notes: { bookingId: g1Bk.id },
          },
          'evt_g1_reconcile'
        );
        assert.strictEqual(g1Wh.status, 200);
        assert.strictEqual(g1Wh.body.outcome, 'refunded_full');
        const g1After = await store.getBookingById(g1Bk.id);
        assert.strictEqual(g1After.refundAmount, 100);
        assert.strictEqual(g1After.pendingRefundAmount, 0);
        assert.strictEqual((await store.getVenueById(createdVenueId)).unpaidCommission, startComm1);

        // G2: Wrong currency in immediate 'processed' response (USD)
        const startComm2 = (await store.getVenueById(createdVenueId)).unpaidCommission;
        const g2Bk = await createPaidBookingWithMethod('razorpay', 100, 5);
        setRazorpayRequestHandlerForTests(async () => ({
          ok: true,
          status: 200,
          data: { id: 'rfnd_g2_bad_curr', status: 'processed', amount: 10000, currency: 'USD', payment_id: g2Bk.razorpayPaymentId },
        }));
        const g2Res = await apiReq('/api/payments/refund', {
          method: 'POST',
          headers: { Authorization: `Bearer ${owner1Token}`, 'x-forwarded-for': '198.51.100.237' },
          body: { bookingId: g2Bk.id, amount: 100 },
        });
        assert.strictEqual(g2Res.status, 502);
        assert.strictEqual(g2Res.body.data.requiresAdminResolution, true);
        assert.strictEqual(g2Res.body.data.pendingRefundAmount, 100);
        assert.strictEqual(g2Res.body.data.refundAmount || 0, 0);
        assert.strictEqual((await store.getVenueById(createdVenueId)).unpaidCommission, startComm2 + 5);

        // G3: Mismatched payment_id in immediate 'processed' response
        const startComm3 = (await store.getVenueById(createdVenueId)).unpaidCommission;
        const g3Bk = await createPaidBookingWithMethod('razorpay', 100, 5);
        setRazorpayRequestHandlerForTests(async () => ({
          ok: true,
          status: 200,
          data: { id: 'rfnd_g3_bad_pay', status: 'processed', amount: 10000, currency: 'INR', payment_id: 'pay_wrong_mismatch_99' },
        }));
        const g3Res = await apiReq('/api/payments/refund', {
          method: 'POST',
          headers: { Authorization: `Bearer ${owner1Token}`, 'x-forwarded-for': '198.51.100.238' },
          body: { bookingId: g3Bk.id, amount: 100 },
        });
        assert.strictEqual(g3Res.status, 502);
        assert.strictEqual(g3Res.body.data.requiresAdminResolution, true);
        assert.strictEqual(g3Res.body.data.pendingRefundAmount, 100);
        assert.strictEqual(g3Res.body.data.refundAmount || 0, 0);
        assert.strictEqual((await store.getVenueById(createdVenueId)).unpaidCommission, startComm3 + 5);

        // G4: Valid immediate Razorpay response succeeds & reverses commission
        const startComm4 = (await store.getVenueById(createdVenueId)).unpaidCommission;
        const g4Bk = await createPaidBookingWithMethod('razorpay', 100, 5);
        setRazorpayRequestHandlerForTests(async () => ({
          ok: true,
          status: 200,
          data: { id: 'rfnd_g4_valid_100', status: 'processed', amount: 10000, currency: 'INR', payment_id: g4Bk.razorpayPaymentId },
        }));
        const g4Res = await apiReq('/api/payments/refund', {
          method: 'POST',
          headers: { Authorization: `Bearer ${owner1Token}`, 'x-forwarded-for': '198.51.100.239' },
          body: { bookingId: g4Bk.id, amount: 100 },
        });
        assert.strictEqual(g4Res.status, 200);
        assert.strictEqual(g4Res.body.data.refundStatus, 'refunded');
        assert.strictEqual(g4Res.body.data.paymentStatus, 'refunded');
        assert.strictEqual(g4Res.body.data.refundAmount, 100);
        assert.strictEqual(g4Res.body.data.pendingRefundAmount, 0);
        assert.ok(!g4Res.body.data.requiresAdminResolution);
        assert.strictEqual(g4Res.body.data.commissionReversed, 5);
        assert.strictEqual((await store.getVenueById(createdVenueId)).unpaidCommission, startComm4);
      } finally {
        setRazorpayRequestHandlerForTests(null);
      }
    });

    await testCase('M4-M6: Manual refund requires valid reference, creates append-only audit records & keeps failed/unauth commission & audits untouched', async () => {
      const baseComm = (await store.getVenueById(createdVenueId)).unpaidCommission;

      // 1-3 & 8 & 10: UPI manual refund initiated -> missing / empty / whitespace refs rejected (400), unauth (403) creates 0 audits & 0 commission change
      const upiAuditBk = await createPaidBookingWithMethod('upi', 100, 5);
      const upiReq = await apiReq('/api/payments/refund', {
        method: 'POST',
        headers: { Authorization: `Bearer ${owner1Token}`, 'x-forwarded-for': '198.51.100.240' },
        body: { bookingId: upiAuditBk.id, amount: 100 },
      });
      assert.strictEqual(upiReq.status, 202);
      const expectedReqId = upiReq.body.data.refundRequests[0].requestId;

      const missingRef = await apiReq('/api/payments/refund/confirm-manual', {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'x-forwarded-for': '198.51.100.240' },
        body: { bookingId: upiAuditBk.id },
      });
      assert.strictEqual(missingRef.status, 400);

      const emptyRef = await apiReq('/api/payments/refund/confirm-manual', {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'x-forwarded-for': '198.51.100.240' },
        body: { bookingId: upiAuditBk.id, reference: '' },
      });
      assert.strictEqual(emptyRef.status, 400);

      const wsRef = await apiReq('/api/payments/refund/confirm-manual', {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'x-forwarded-for': '198.51.100.240' },
        body: { bookingId: upiAuditBk.id, reference: '   \t\n  ' },
      });
      assert.strictEqual(wsRef.status, 400);

      const unauthConfirm = await apiReq('/api/payments/refund/confirm-manual', {
        method: 'POST',
        headers: { Authorization: `Bearer ${owner2Token}`, 'x-forwarded-for': '198.51.100.240' },
        body: { bookingId: upiAuditBk.id, reference: 'UTR/UNAUTH/123456' },
      });
      assert.strictEqual(unauthConfirm.status, 403);

      // Verify NO audit record created & commission unchanged after failed/unauth confirmations
      assert.strictEqual((await store.getManualRefundAudits({ bookingId: upiAuditBk.id })).length, 0);
      assert.strictEqual((await store.getVenueById(createdVenueId)).unpaidCommission, baseComm + 5);
      const stillPendingBk = await store.getBookingById(upiAuditBk.id);
      assert.strictEqual(stillPendingBk.refundStatus, 'manual_refund_required');
      assert.strictEqual(stillPendingBk.paymentStatus, 'paid');

      // 4, 6, 7 & 9: Valid UPI reference confirms payout -> exact append-only audit created & dup creates NO second audit
      const validUpiConfirm = await apiReq('/api/payments/refund/confirm-manual', {
        method: 'POST',
        headers: { Authorization: `Bearer ${owner1Token}`, 'x-forwarded-for': '198.51.100.241' },
        body: { bookingId: upiAuditBk.id, reference: '  UTR/UPI/987654321098  ' },
      });
      assert.strictEqual(validUpiConfirm.status, 200);
      assert.strictEqual(validUpiConfirm.body.auditRecord.bookingId, upiAuditBk.id);
      assert.strictEqual(validUpiConfirm.body.auditRecord.refundRequestId, expectedReqId);
      assert.strictEqual(validUpiConfirm.body.auditRecord.refundAmount, 100);
      assert.strictEqual(validUpiConfirm.body.auditRecord.paymentMethod, 'upi');
      assert.strictEqual(validUpiConfirm.body.auditRecord.reference, 'UTR/UPI/987654321098');
      assert.strictEqual(validUpiConfirm.body.auditRecord.confirmedBy, owner1User.id);
      assert.ok(validUpiConfirm.body.auditRecord.confirmedAt);
      assert.strictEqual(validUpiConfirm.body.auditRecord.previousRefundStatus, 'manual_refund_required');
      assert.strictEqual(validUpiConfirm.body.auditRecord.resultingRefundStatus, 'refunded');
      assert.strictEqual((await store.getVenueById(createdVenueId)).unpaidCommission, baseComm);

      // Duplicate attempt blocked 409 and creates NO second audit record
      const dupAuditTry = await apiReq('/api/payments/refund/confirm-manual', {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'x-forwarded-for': '198.51.100.241' },
        body: { bookingId: upiAuditBk.id, reference: 'UTR/UPI/SECOND-TRY' },
      });
      assert.strictEqual(dupAuditTry.status, 409);

      const upiAuditsRes = await apiReq(`/api/payments/refund/audits?bookingId=${upiAuditBk.id}`, {
        headers: { Authorization: `Bearer ${owner1Token}` },
      });
      assert.strictEqual(upiAuditsRes.status, 200);
      assert.strictEqual(upiAuditsRes.body.data.length, 1);

      // Unrelated owner blocked from reading audits of owner1's booking
      const unauthAuditRead = await apiReq(`/api/payments/refund/audits?bookingId=${upiAuditBk.id}`, {
        headers: { Authorization: `Bearer ${owner2Token}` },
      });
      assert.strictEqual(unauthAuditRead.status, 403);

      // 5 & append-only preservation: Valid cash receipt accepted & trimmed, ordinary booking updates preserve audit records
      const cashAuditBk = await createPaidBookingWithMethod('pay_at_venue', 100, 5);
      const cashReq = await apiReq('/api/payments/refund', {
        method: 'POST',
        headers: { Authorization: `Bearer ${owner1Token}`, 'x-forwarded-for': '198.51.100.242' },
        body: { bookingId: cashAuditBk.id, amount: 100 },
      });
      assert.strictEqual(cashReq.status, 202);
      const cashReqId = cashReq.body.data.refundRequests[0].requestId;

      const validCashConfirm = await apiReq('/api/payments/refund/confirm-manual', {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'x-forwarded-for': '198.51.100.242' },
        body: { bookingId: cashAuditBk.id, reference: '  CASH-RCPT-2026/009  ' },
      });
      assert.strictEqual(validCashConfirm.status, 200);
      assert.strictEqual(validCashConfirm.body.auditRecord.paymentMethod, 'pay_at_venue');
      assert.strictEqual(validCashConfirm.body.auditRecord.reference, 'CASH-RCPT-2026/009');
      assert.strictEqual(validCashConfirm.body.auditRecord.refundRequestId, cashReqId);
      assert.strictEqual(validCashConfirm.body.auditRecord.confirmedBy, adminUser.id);
      assert.strictEqual((await store.getVenueById(createdVenueId)).unpaidCommission, baseComm);

      // Ordinary booking updates MUST NOT overwrite or delete manual refund audit records
      const bkRefresh = await store.getBookingById(cashAuditBk.id);
      bkRefresh.notes = 'Updated booking note after audit';
      await store.saveBookingUpdates(bkRefresh);
      const cashAuditsAfterUpdate = await store.getManualRefundAudits({ bookingId: cashAuditBk.id });
      assert.strictEqual(cashAuditsAfterUpdate.length, 1);
      assert.strictEqual(cashAuditsAfterUpdate[0].reference, 'CASH-RCPT-2026/009');
    });

    // =====================================================
    // MR1 - MR10: MULTI-RESOURCE BOOKING SYSTEM REGRESSION SUITE
    // =====================================================
    const mrVenueRes = await apiReq('/api/owner/venues', {
      method: 'POST',
      headers: { Authorization: `Bearer ${owner1Token}`, 'x-forwarded-for': '198.51.100.50' },
      body: {
        name: 'Kurnool Multi-Resource Arena',
        area: 'Gayatri Estate',
        pricePerHour: 1000,
        weekendPricePerHour: 1200,
        openHour: 6,
        closeHour: 22,
        ownerFullName: 'Owner One',
        ownerPhone: '9876543210',
        governmentIdNumber: 'EB-MR-1001',
        ownerUpiId: 'owner1@okaxis',
        images: [PNG_DATA_URI],
        sports: ['cricket', 'badminton', 'football'],
        resources: [
          { name: 'Net 1', sportSlug: 'cricket', pricePerHour: 800, weekendPricePerHour: 1000 },
          { name: 'Net 2', sportSlug: 'cricket', pricePerHour: 1200, weekendPricePerHour: 1400 },
          { name: 'Net 3', sportSlug: 'cricket', pricePerHour: 900, weekendPricePerHour: 1100 },
        ],
      },
    });
    assert.strictEqual(mrVenueRes.status, 201);
    const mrVenueId = mrVenueRes.body.data.id;
    await apiReq(`/api/owner/admin/venues/${mrVenueId}/verify`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: { status: 'verified' },
    });

    const mrVenueResources = await store.getVenueResources(mrVenueId, true);
    const net1 = mrVenueResources.find((r) => r.name === 'Net 1');
    const net2 = mrVenueResources.find((r) => r.name === 'Net 2');
    const net3 = mrVenueResources.find((r) => r.name === 'Net 3');
    assert.ok(net1 && net2 && net3, 'Net 1, Net 2, Net 3 should exist on multi-resource venue');

    const player2User = await store.createUser({
      id: 'usr_test_player_mr2',
      name: 'Second Player',
      email: 'player2.mr@example.com',
      role: 'player',
      authProvider: 'google',
      emailVerified: true,
      createdAt: new Date().toISOString(),
    });
    const player2Token = signTestJwt(player2User);

    const mrDate = getFutureIstDate(4);

    await testCase('MR1: Two users book different cricket nets simultaneously (Net 1 & Net 2 at 6 AM - 7 AM)', async () => {
      const [b1, b2] = await Promise.all([
        apiReq('/api/bookings', {
          method: 'POST',
          headers: { Authorization: `Bearer ${playerToken}`, 'x-forwarded-for': '198.51.100.51' },
          body: {
            venueId: mrVenueId,
            resourceId: net1.id,
            sportSlug: 'cricket',
            date: mrDate,
            startHour: 6,
            hours: 1,
            playerName: 'Player Net 1',
            playerPhone: '9876543211',
            playersCount: 6,
            paymentMethod: 'pay_at_venue',
          },
        }),
        apiReq('/api/bookings', {
          method: 'POST',
          headers: { Authorization: `Bearer ${player2Token}`, 'x-forwarded-for': '198.51.100.52' },
          body: {
            venueId: mrVenueId,
            resourceId: net2.id,
            sportSlug: 'cricket',
            date: mrDate,
            startHour: 6,
            hours: 1,
            playerName: 'Player Net 2',
            playerPhone: '9876543212',
            playersCount: 6,
            paymentMethod: 'pay_at_venue',
          },
        }),
      ]);

      assert.strictEqual(b1.status, 201, `Net 1 booking must succeed: ${JSON.stringify(b1.body)}`);
      assert.strictEqual(b2.status, 201, `Net 2 simultaneous booking must succeed: ${JSON.stringify(b2.body)}`);
      assert.strictEqual(b1.body.data.resourceId, net1.id);
      assert.strictEqual(b1.body.data.resourceName, 'Net 1');
      assert.strictEqual(b2.body.data.resourceId, net2.id);
      assert.strictEqual(b2.body.data.resourceName, 'Net 2');
    });

    await testCase('MR2: Two users attempting to book the same net simultaneously allow 1 booking & reject 2nd (409)', async () => {
      const [r1, r2] = await Promise.all([
        apiReq('/api/bookings', {
          method: 'POST',
          headers: { Authorization: `Bearer ${playerToken}`, 'x-forwarded-for': '198.51.100.53' },
          body: {
            venueId: mrVenueId,
            resourceId: net1.id,
            sportSlug: 'cricket',
            date: mrDate,
            startHour: 9,
            hours: 1,
            playerName: 'Concurrent A',
            playerPhone: '9876543213',
            playersCount: 4,
            paymentMethod: 'pay_at_venue',
          },
        }),
        apiReq('/api/bookings', {
          method: 'POST',
          headers: { Authorization: `Bearer ${player2Token}`, 'x-forwarded-for': '198.51.100.54' },
          body: {
            venueId: mrVenueId,
            resourceId: net1.id,
            sportSlug: 'cricket',
            date: mrDate,
            startHour: 9,
            hours: 1,
            playerName: 'Concurrent B',
            playerPhone: '9876543214',
            playersCount: 4,
            paymentMethod: 'pay_at_venue',
          },
        }),
      ]);

      const statuses = [r1.status, r2.status].sort((a, b) => a - b);
      assert.deepStrictEqual(statuses, [201, 409], `Expected [201, 409] on same-net race, got ${JSON.stringify(statuses)}`);

      // Multi-hour overlapping range on the same net must also be blocked (409)
      const overlap = await apiReq('/api/bookings', {
        method: 'POST',
        headers: { Authorization: `Bearer ${player2Token}`, 'x-forwarded-for': '198.51.100.55' },
        body: {
          venueId: mrVenueId,
          resourceId: net1.id,
          sportSlug: 'cricket',
          date: mrDate,
          startHour: 8,
          hours: 2,
          playerName: 'Overlap Tester',
          playerPhone: '9876543215',
          playersCount: 4,
          paymentMethod: 'pay_at_venue',
        },
      });
      assert.strictEqual(overlap.status, 409);
    });

    await testCase('MR3: Different badminton courts booked simultaneously + per-court slot visibility & owner filtering', async () => {
      const c1Res = await apiReq(`/api/owner/venues/${mrVenueId}/resources`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${owner1Token}` },
        body: { name: 'Court 1', sportSlug: 'badminton', pricePerHour: 500, weekendPricePerHour: 600 },
      });
      const c2Res = await apiReq(`/api/owner/venues/${mrVenueId}/resources`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${owner1Token}` },
        body: { name: 'Court 2', sportSlug: 'badminton', pricePerHour: 650, weekendPricePerHour: 750 },
      });
      assert.strictEqual(c1Res.status, 201);
      assert.strictEqual(c2Res.status, 201);
      const court1 = c1Res.body.data;
      const court2 = c2Res.body.data;

      const [cb1, cb2] = await Promise.all([
        apiReq('/api/bookings', {
          method: 'POST',
          headers: { Authorization: `Bearer ${playerToken}`, 'x-forwarded-for': '198.51.100.56' },
          body: {
            venueId: mrVenueId,
            resourceId: court1.id,
            sportSlug: 'badminton',
            date: mrDate,
            startHour: 11,
            hours: 1,
            playerName: 'Shuttler One',
            playerPhone: '9876543216',
            playersCount: 4,
            paymentMethod: 'pay_at_venue',
          },
        }),
        apiReq('/api/bookings', {
          method: 'POST',
          headers: { Authorization: `Bearer ${player2Token}`, 'x-forwarded-for': '198.51.100.57' },
          body: {
            venueId: mrVenueId,
            resourceId: court2.id,
            sportSlug: 'badminton',
            date: mrDate,
            startHour: 11,
            hours: 1,
            playerName: 'Shuttler Two',
            playerPhone: '9876543217',
            playersCount: 4,
            paymentMethod: 'pay_at_venue',
          },
        }),
      ]);
      assert.strictEqual(cb1.status, 201);
      assert.strictEqual(cb2.status, 201);

      // Court 1 hour 11 is booked; Net 3 hour 11 remains unbooked!
      const c1Slots = await apiReq(`/api/venues/${mrVenueId}/slots?date=${mrDate}&resourceId=${court1.id}`);
      const n3Slots = await apiReq(`/api/venues/${mrVenueId}/slots?date=${mrDate}&resourceId=${net3.id}`);
      assert.strictEqual(c1Slots.body.data.find((s) => s.hour === 11).isBooked, true);
      assert.strictEqual(n3Slots.body.data.find((s) => s.hour === 11).isBooked, false);

      // Owner views bookings filtered separately by Court 1
      const ownerFilter = await apiReq(`/api/owner/bookings?venueId=${mrVenueId}&resourceId=${court1.id}`, {
        headers: { Authorization: `Bearer ${owner1Token}` },
      });
      assert.strictEqual(ownerFilter.status, 200);
      assert.strictEqual(ownerFilter.body.data.length, 1);
      assert.strictEqual(ownerFilter.body.data[0].resourceId, court1.id);
    });

    await testCase('MR4: Resource-specific pricing drives slot display, booking total & 5% commission + live price edits', async () => {
      // Pick a known weekday date so weekday vs weekend prices stay deterministic
      let weekdayDate = getFutureIstDate(5);
      while ([0, 6].includes(new Date(`${weekdayDate}T12:00:00Z`).getUTCDay())) {
        weekdayDate = getFutureIstDate(6);
      }

      const n1Slots = await apiReq(`/api/venues/${mrVenueId}/slots?date=${weekdayDate}&resourceId=${net1.id}`);
      const n2Slots = await apiReq(`/api/venues/${mrVenueId}/slots?date=${weekdayDate}&resourceId=${net2.id}`);
      assert.strictEqual(n1Slots.body.data[0].price, 800);
      assert.strictEqual(n2Slots.body.data[0].price, 1200);

      // Book Net 1 (₹800 -> +5% = ₹40 -> ₹840) and Net 2 (₹1200 -> +5% = ₹60 -> ₹1260)
      const bkN1 = await apiReq('/api/bookings', {
        method: 'POST',
        headers: { Authorization: `Bearer ${playerToken}`, 'x-forwarded-for': '198.51.100.58' },
        body: {
          venueId: mrVenueId,
          resourceId: net1.id,
          sportSlug: 'cricket',
          date: weekdayDate,
          startHour: 7,
          hours: 1,
          playerName: 'Price Test 1',
          playerPhone: '9876543218',
          playersCount: 4,
          paymentMethod: 'pay_at_venue',
        },
      });
      assert.strictEqual(bkN1.status, 201);
      assert.strictEqual(bkN1.body.data.baseAmount, 800);
      assert.strictEqual(bkN1.body.data.platformCommission, 40);
      assert.strictEqual(bkN1.body.data.amount, 840);

      const bkN2 = await apiReq('/api/bookings', {
        method: 'POST',
        headers: { Authorization: `Bearer ${player2Token}`, 'x-forwarded-for': '198.51.100.59' },
        body: {
          venueId: mrVenueId,
          resourceId: net2.id,
          sportSlug: 'cricket',
          date: weekdayDate,
          startHour: 7,
          hours: 1,
          playerName: 'Price Test 2',
          playerPhone: '9876543219',
          playersCount: 4,
          paymentMethod: 'pay_at_venue',
        },
      });
      assert.strictEqual(bkN2.status, 201);
      assert.strictEqual(bkN2.body.data.baseAmount, 1200);
      assert.strictEqual(bkN2.body.data.platformCommission, 60);
      assert.strictEqual(bkN2.body.data.amount, 1260);

      // Edit Net 3 name and price, verify reflected in subsequent slot price
      const editRes = await apiReq(`/api/owner/venues/${mrVenueId}/resources/${net3.id}`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${owner1Token}` },
        body: { name: 'Net 3 Pro', pricePerHour: 1500 },
      });
      assert.strictEqual(editRes.status, 200);
      assert.strictEqual(editRes.body.data.name, 'Net 3 Pro');
      const editedSlots = await apiReq(`/api/venues/${mrVenueId}/slots?date=${weekdayDate}&resourceId=${net3.id}`);
      assert.strictEqual(editedSlots.body.data[0].price, 1500);
    });

    await testCase('MR5: Disabled resource blocks new bookings cleanly & re-enabling restores availability', async () => {
      const toggleOff = await apiReq(`/api/owner/venues/${mrVenueId}/resources/${net3.id}/toggle`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${owner1Token}` },
      });
      assert.strictEqual(toggleOff.status, 200);
      assert.strictEqual(toggleOff.body.data.isActive, false);
      assert.strictEqual(toggleOff.body.data.status, 'disabled');

      const slotsDisabled = await apiReq(`/api/venues/${mrVenueId}/slots?date=${mrDate}&resourceId=${net3.id}`);
      assert.strictEqual(slotsDisabled.body.data[0].isDisabled, true);

      const attemptDisabled = await apiReq('/api/bookings', {
        method: 'POST',
        headers: { Authorization: `Bearer ${playerToken}`, 'x-forwarded-for': '198.51.100.60' },
        body: {
          venueId: mrVenueId,
          resourceId: net3.id,
          sportSlug: 'cricket',
          date: mrDate,
          startHour: 13,
          hours: 1,
          playerName: 'Disabled Tester',
          playerPhone: '9876543220',
          playersCount: 4,
          paymentMethod: 'pay_at_venue',
        },
      });
      assert.strictEqual(attemptDisabled.status, 400);

      // Re-enable Net 3 and verify booking works again
      const toggleOn = await apiReq(`/api/owner/venues/${mrVenueId}/resources/${net3.id}/toggle`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${owner1Token}` },
      });
      assert.strictEqual(toggleOn.status, 200);
      assert.strictEqual(toggleOn.body.data.isActive, true);

      const attemptEnabled = await apiReq('/api/bookings', {
        method: 'POST',
        headers: { Authorization: `Bearer ${playerToken}`, 'x-forwarded-for': '198.51.100.61' },
        body: {
          venueId: mrVenueId,
          resourceId: net3.id,
          sportSlug: 'cricket',
          date: mrDate,
          startHour: 13,
          hours: 1,
          playerName: 'Re-enabled Player',
          playerPhone: '9876543221',
          playersCount: 4,
          paymentMethod: 'pay_at_venue',
        },
      });
      assert.strictEqual(attemptEnabled.status, 201);
    });

    await testCase('MR6: Maintenance mode & scheduled maintenance windows block targeted hours without affecting other resources', async () => {
      // Whole-resource maintenance on Net 3
      const maintOn = await apiReq(`/api/owner/venues/${mrVenueId}/resources/${net3.id}/maintenance`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${owner1Token}` },
        body: { enabled: true, reason: 'Pitch resurfacing' },
      });
      assert.strictEqual(maintOn.status, 200);
      assert.strictEqual(maintOn.body.data.status, 'maintenance');

      const wholeBlocked = await apiReq('/api/bookings', {
        method: 'POST',
        headers: { Authorization: `Bearer ${playerToken}`, 'x-forwarded-for': '198.51.100.62' },
        body: {
          venueId: mrVenueId,
          resourceId: net3.id,
          sportSlug: 'cricket',
          date: mrDate,
          startHour: 15,
          hours: 1,
          playerName: 'Maint Tester',
          playerPhone: '9876543222',
          playersCount: 4,
          paymentMethod: 'pay_at_venue',
        },
      });
      assert.strictEqual(wholeBlocked.status, 409);

      // End whole-resource maintenance, add scheduled 16:00-18:00 window on Net 3
      const maintWin = await apiReq(`/api/owner/venues/${mrVenueId}/resources/${net3.id}/maintenance`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${owner1Token}` },
        body: { enabled: false, date: mrDate, startHour: 16, endHour: 18, reason: 'Evening floodlight check' },
      });
      assert.strictEqual(maintWin.status, 200);

      const slotsWithMaint = await apiReq(`/api/venues/${mrVenueId}/slots?date=${mrDate}&resourceId=${net3.id}`);
      assert.strictEqual(slotsWithMaint.body.data.find((s) => s.hour === 16).isMaintenance, true);
      assert.strictEqual(slotsWithMaint.body.data.find((s) => s.hour === 18).isMaintenance, false);

      // Booking overlapping 16:00 on Net 3 fails (409), while 16:00 on Net 2 succeeds (201)
      const winFail = await apiReq('/api/bookings', {
        method: 'POST',
        headers: { Authorization: `Bearer ${playerToken}`, 'x-forwarded-for': '198.51.100.63' },
        body: {
          venueId: mrVenueId,
          resourceId: net3.id,
          sportSlug: 'cricket',
          date: mrDate,
          startHour: 16,
          hours: 1,
          playerName: 'Win Overlap',
          playerPhone: '9876543223',
          playersCount: 4,
          paymentMethod: 'pay_at_venue',
        },
      });
      assert.strictEqual(winFail.status, 409);

      const net2Free = await apiReq('/api/bookings', {
        method: 'POST',
        headers: { Authorization: `Bearer ${player2Token}`, 'x-forwarded-for': '198.51.100.64' },
        body: {
          venueId: mrVenueId,
          resourceId: net2.id,
          sportSlug: 'cricket',
          date: mrDate,
          startHour: 16,
          hours: 1,
          playerName: 'Other Net Ok',
          playerPhone: '9876543224',
          playersCount: 4,
          paymentMethod: 'pay_at_venue',
        },
      });
      assert.strictEqual(net2Free.status, 201);
    });

    await testCase('MR7: Safe migration preserves existing legacy bookings & binds default venue resources without data loss', async () => {
      // Simulate restoring a legacy backup that has venues & bookings without resources / resourceId
      const legacyDate = getFutureIstDate(7);
      const legacyVenueId = `ven_legacy_${Date.now()}`;
      const legacyBookingId = `bkg_legacy_${Date.now()}`;
      const imported = await store.restoreBackup({
        venues: [
          {
            id: legacyVenueId,
            ownerId: owner1User.id,
            name: 'Legacy Ground Kurnool',
            slug: `legacy-ground-${Date.now()}`,
            city: 'Kurnool',
            area: 'B-Camp',
            address: 'B-Camp, Kurnool',
            description: 'Legacy turf',
            pricePerHour: 700,
            weekendPricePerHour: 800,
            openHour: 6,
            closeHour: 22,
            isIndoor: false,
            isFeatured: false,
            isActive: true,
            amenities: ['Parking'],
            images: [PNG_DATA_URI],
            sports: ['cricket'],
            rating: 4.8,
            reviewCount: 2,
            cancellationPolicy: 'Standard',
            isVerified: true,
            verificationStatus: 'verified',
            commissionRate: 0.05,
            unpaidCommission: 0,
            commissionThreshold: 300,
            isCommissionBlocked: false,
            createdAt: new Date().toISOString(),
          },
        ],
        bookings: [
          {
            id: legacyBookingId,
            bookingRef: 'BMG-LEG001',
            userId: playerUser.id,
            userEmail: playerUser.email,
            venueId: legacyVenueId,
            venueName: 'Legacy Ground Kurnool',
            venueArea: 'B-Camp',
            sportSlug: 'cricket',
            sportName: 'Cricket',
            date: legacyDate,
            startHour: 18,
            endHour: 19,
            hours: 1,
            playerName: 'Legacy Player',
            playerPhone: '9876543200',
            playersCount: 8,
            baseAmount: 700,
            platformCommission: 35,
            amount: 735,
            turfEarnings: 700,
            status: 'confirmed',
            paymentStatus: 'paid',
            paymentMethod: 'pay_at_venue',
            createdAt: new Date().toISOString(),
          },
        ],
      });
      assert.strictEqual(imported, true);

      const migratedResources = await store.getVenueResources(legacyVenueId, true);
      assert.ok(migratedResources.length >= 1, 'Legacy venue must get a default resource after migration');
      const defRes = migratedResources[0];

      // Booking must still exist intact (amount/status/player untouched) AND be blocked from overlapping new bookings on default resource
      const migratedBk = await store.getBookingById(legacyBookingId);
      assert.ok(migratedBk, 'Existing legacy booking must remain intact');
      assert.strictEqual(migratedBk.amount, 735);
      assert.strictEqual(migratedBk.status, 'confirmed');

      const overlapLegacy = await apiReq('/api/bookings', {
        method: 'POST',
        headers: { Authorization: `Bearer ${player2Token}`, 'x-forwarded-for': '198.51.100.65' },
        body: {
          venueId: legacyVenueId,
          resourceId: defRes.id,
          sportSlug: 'cricket',
          date: legacyDate,
          startHour: 18,
          hours: 1,
          playerName: 'Overlap Legacy',
          playerPhone: '9876543201',
          playersCount: 4,
          paymentMethod: 'pay_at_venue',
        },
      });
      assert.strictEqual(overlapLegacy.status, 409, 'Migrated booking must still prevent overlapping booking on default resource');
    });

    await testCase('MR8: Razorpay & manual refund + 5% commission accounting stay exact once per resource booking', async () => {
      const commBefore = (await store.getVenueById(mrVenueId)).unpaidCommission;
      const rzpDate = getFutureIstDate(8);
      // Create Razorpay booking on Net 2 (₹1200 + ₹60 = ₹1260 on weekday)
      let payDay = rzpDate;
      while ([0, 6].includes(new Date(`${payDay}T12:00:00Z`).getUTCDay())) {
        payDay = getFutureIstDate(9);
      }

      const bkRes = await apiReq('/api/bookings', {
        method: 'POST',
        headers: { Authorization: `Bearer ${playerToken}`, 'x-forwarded-for': '198.51.100.66' },
        body: {
          venueId: mrVenueId,
          resourceId: net2.id,
          sportSlug: 'cricket',
          date: payDay,
          startHour: 10,
          hours: 1,
          playerName: 'Rzp Resource Player',
          playerPhone: '9876543225',
          playersCount: 6,
          paymentMethod: 'razorpay',
        },
      });
      assert.strictEqual(bkRes.status, 201);
      const bk = bkRes.body.data;
      assert.strictEqual(bk.resourceId, net2.id);
      assert.strictEqual(bk.resourceName, 'Net 2');
      assert.strictEqual(bk.baseAmount, 1200);
      assert.strictEqual(bk.platformCommission, 60);
      assert.strictEqual(bk.amount, 1260);

      // Verify payment signature and confirm booking -> exactly ONE commission accrual (+₹60)
      const orderId = `order_mr_${Date.now()}`;
      const paymentId = `pay_mr_${Date.now()}`;
      const bkStored = await store.getBookingById(bk.id);
      bkStored.razorpayOrderId = orderId;
      await store.saveBookingUpdates(bkStored);

      const sig = crypto.createHmac('sha256', TEST_RZP_SECRET).update(`${orderId}|${paymentId}`).digest('hex');
      const verRes = await apiReq('/api/payments/verify', {
        method: 'POST',
        headers: { Authorization: `Bearer ${playerToken}`, 'x-forwarded-for': '198.51.100.66' },
        body: { bookingId: bk.id, razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: sig },
      });
      assert.strictEqual(verRes.status, 200);
      assert.strictEqual(verRes.body.data.status, 'confirmed');
      assert.strictEqual(verRes.body.data.paymentStatus, 'paid');
      assert.strictEqual((await store.getVenueById(mrVenueId)).unpaidCommission, commBefore + 60);

      const ledgerAfterPay = (await store.getCommissionLedger({ venueId: mrVenueId })).filter(
        (e) => e.bookingId === bk.id && e.type === 'accrual'
      );
      assert.strictEqual(ledgerAfterPay.length, 1, 'Must produce exactly one accrual record for resource booking');

      // Refund via Razorpay mock & verify commission reverses cleanly by ₹60 back to commBefore
      try {
        setRazorpayRequestHandlerForTests(async () => ({
          ok: true,
          status: 200,
          data: { id: 'rfnd_mr_net2_full', status: 'processed', amount: 126000, currency: 'INR', payment_id: paymentId },
        }));
        const rfRes = await apiReq('/api/payments/refund', {
          method: 'POST',
          headers: { Authorization: `Bearer ${owner1Token}`, 'x-forwarded-for': '198.51.100.66' },
          body: { bookingId: bk.id, amount: 1260 },
        });
        assert.strictEqual(rfRes.status, 200);
        assert.strictEqual(rfRes.body.data.paymentStatus, 'refunded');
        assert.strictEqual(rfRes.body.data.commissionReversed, 60);
        assert.strictEqual(rfRes.body.data.resourceId, net2.id);
        assert.strictEqual((await store.getVenueById(mrVenueId)).unpaidCommission, commBefore);
      } finally {
        setRazorpayRequestHandlerForTests(null);
      }
    });

    await testCase('MR9: PostgresStore concurrent per-resource booking & FOR UPDATE locking simulation (different vs same resource)', async () => {
      const { PostgresStore } = require('../dist/db/postgresStore.js');
      const pgStore = new PostgresStore('postgresql://localhost:5432/book_my_game_mr_unit');
      const nowIso = new Date().toISOString();
      const pgVenueRow = {
        id: 'ven_pg_mr_1',
        owner_id: owner1User.id,
        name: 'PG Multi-Resource Arena',
        slug: 'pg-mr-arena',
        city: 'Kurnool',
        area: 'Budhawarpet',
        address: 'Main Rd',
        description: 'PG Arena',
        price_per_hour: 1000,
        weekend_price_per_hour: 1200,
        open_hour: 6,
        close_hour: 22,
        is_indoor: false,
        is_featured: false,
        is_active: true,
        amenities: [],
        images: [],
        sports: ['cricket'],
        rating: 5,
        review_count: 0,
        cancellation_policy: 'Standard',
        is_verified: true,
        verification_status: 'verified',
        commission_rate: 0.05,
        unpaid_commission: 0,
        commission_threshold: 300,
        is_commission_blocked: false,
        created_at: nowIso,
      };
      const pgResourceRows = [
        {
          id: 'res_pg_net1',
          venue_id: 'ven_pg_mr_1',
          name: 'Net 1',
          sport_slug: 'cricket',
          price_per_hour: 800,
          weekend_price_per_hour: 1000,
          is_active: true,
          status: 'active',
          maintenance_windows: [],
          is_default: true,
          created_at: nowIso,
        },
        {
          id: 'res_pg_net2',
          venue_id: 'ven_pg_mr_1',
          name: 'Net 2',
          sport_slug: 'cricket',
          price_per_hour: 1200,
          weekend_price_per_hour: 1400,
          is_active: true,
          status: 'active',
          maintenance_windows: [],
          is_default: false,
          created_at: nowIso,
        },
      ];
      const pgBookings = [];
      const sqlLog = [];
      const resourceLocks = new Map();

      pgStore.pool = {
        connect: async () => {
          const heldLocks = [];
          return {
            query: async (sql, params = []) => {
              const cleanSql = sql.replace(/\s+/g, ' ').trim();
              sqlLog.push(cleanSql);
              if (cleanSql === 'BEGIN' || cleanSql === 'BEGIN ISOLATION LEVEL SERIALIZABLE' || cleanSql === 'COMMIT' || cleanSql === 'ROLLBACK') {
                if (cleanSql === 'COMMIT' || cleanSql === 'ROLLBACK') {
                  while (heldLocks.length > 0) heldLocks.pop()();
                }
                return { rowCount: 0, rows: [] };
              }
              if (cleanSql.startsWith('UPDATE bookings SET status = \'expired\'')) {
                return { rowCount: 0, rows: [] };
              }
              if (cleanSql.includes('FROM venues WHERE id = $1')) {
                return { rowCount: 1, rows: [{ ...pgVenueRow }] };
              }
              if (cleanSql.includes('FROM venue_resources WHERE id = $1 AND venue_id = $2 FOR UPDATE')) {
                const lockKey = params[0];
                const prev = resourceLocks.get(lockKey) || Promise.resolve();
                let unlock = () => {};
                const next = new Promise((res) => { unlock = res; });
                resourceLocks.set(lockKey, prev.then(() => next));
                await prev;
                heldLocks.push(unlock);
                const found = pgResourceRows.find((r) => r.id === params[0] && r.venue_id === params[1]);
                return found ? { rowCount: 1, rows: [{ ...found }] } : { rowCount: 0, rows: [] };
              }
              if (cleanSql.includes('SELECT id FROM bookings') && cleanSql.includes('resource_id = $2')) {
                const [vId, rId, bDate, sH, eH] = params;
                const hit = pgBookings.find(
                  (b) => b.venue_id === vId && b.resource_id === rId && b.booking_date === bDate && sH < b.end_hour && eH > b.start_hour
                );
                return hit ? { rowCount: 1, rows: [{ id: hit.id }] } : { rowCount: 0, rows: [] };
              }
              if (cleanSql.startsWith('INSERT INTO bookings')) {
                const row = {
                  id: params[0],
                  booking_ref: params[1],
                  user_id: params[2],
                  user_email: params[3],
                  venue_id: params[4],
                  venue_name: params[5],
                  venue_area: params[6],
                  sport_slug: params[7],
                  sport_name: params[8],
                  booking_date: params[9],
                  start_hour: params[10],
                  end_hour: params[11],
                  hours: params[12],
                  player_name: params[13],
                  player_phone: params[14],
                  players_count: params[15],
                  base_amount: params[16],
                  platform_commission: params[17],
                  amount: params[18],
                  turf_earnings: params[19],
                  status: params[20],
                  payment_status: params[21],
                  payment_method: params[22],
                  processed_refund_ids: [],
                  refund_requests: [],
                  created_at: params[52],
                  resource_id: params[53],
                  resource_name: params[54],
                };
                pgBookings.push(row);
                return { rowCount: 1, rows: [row] };
              }
              return { rowCount: 0, rows: [] };
            },
            release: () => {
              while (heldLocks.length > 0) heldLocks.pop()();
            },
          };
        },
      };

      const pgDate = getFutureIstDate(10);
      const makePgBuilder = (userId, startHour) => (venue, resource) => ({
        id: `bkg_pg_${resource.id}_${Math.random().toString(36).slice(2, 8)}`,
        bookingRef: `BMG-${crypto.randomInt(100000, 999999)}`,
        userId,
        userEmail: `${userId}@example.com`,
        venueId: venue.id,
        venueName: venue.name,
        venueArea: venue.area,
        resourceId: resource.id,
        resourceName: resource.name,
        sportSlug: 'cricket',
        sportName: 'Cricket',
        date: pgDate,
        startHour,
        endHour: startHour + 1,
        hours: 1,
        playerName: 'PG Concurrent',
        playerPhone: '9876543299',
        playersCount: 4,
        baseAmount: resource.pricePerHour,
        platformCommission: Math.round(resource.pricePerHour * 0.05),
        amount: resource.pricePerHour + Math.round(resource.pricePerHour * 0.05),
        turfEarnings: resource.pricePerHour,
        status: 'confirmed',
        paymentStatus: 'unpaid',
        paymentMethod: 'pay_at_venue',
        createdAt: new Date().toISOString(),
      });

      // Concurrent booking on Net 1 & Net 2 at same hour must BOTH succeed
      const [pgNet1, pgNet2] = await Promise.all([
        pgStore.createBookingAtomic('ven_pg_mr_1', makePgBuilder('u1', 7), 'res_pg_net1'),
        pgStore.createBookingAtomic('ven_pg_mr_1', makePgBuilder('u2', 7), 'res_pg_net2'),
      ]);
      assert.strictEqual(pgNet1.ok, true);
      assert.strictEqual(pgNet2.ok, true);
      assert.strictEqual(pgNet1.booking.resourceId, 'res_pg_net1');
      assert.strictEqual(pgNet2.booking.resourceId, 'res_pg_net2');

      // Concurrent booking on SAME resource (Net 1, hour 8): only 1 succeeds, 2nd gets 409
      const [sameA, sameB] = await Promise.all([
        pgStore.createBookingAtomic('ven_pg_mr_1', makePgBuilder('u1', 8), 'res_pg_net1'),
        pgStore.createBookingAtomic('ven_pg_mr_1', makePgBuilder('u2', 8), 'res_pg_net1'),
      ]);
      const okCnt = [sameA, sameB].filter((x) => x.ok).length;
      const failRes = [sameA, sameB].find((x) => !x.ok);
      assert.strictEqual(okCnt, 1, 'PG FOR UPDATE resource lock must allow only 1 booking on same net/hour');
      assert.strictEqual(failRes.status, 409);
      assert.ok(sqlLog.some((s) => s.includes('FROM venue_resources WHERE id = $1 AND venue_id = $2 FOR UPDATE')));
      assert.ok(sqlLog.some((s) => s.includes('resource_id') && s.includes('resource_name')));
    });

    await testCase('MR10: Owner authorization & venue-resource ownership isolation enforced (403 / 404)', async () => {
      // Player rejected (403) from creating/listing/updating/toggling/deleting resources
      const plAdd = await apiReq(`/api/owner/venues/${mrVenueId}/resources`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${playerToken}` },
        body: { name: 'Hack Court', pricePerHour: 100 },
      });
      assert.strictEqual(plAdd.status, 403);

      // Unrelated owner2 rejected (403) across resource CRUD endpoints
      const o2List = await apiReq(`/api/owner/venues/${mrVenueId}/resources`, {
        headers: { Authorization: `Bearer ${owner2Token}` },
      });
      assert.strictEqual(o2List.status, 403);

      const o2Add = await apiReq(`/api/owner/venues/${mrVenueId}/resources`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${owner2Token}` },
        body: { name: 'Unauth Net', pricePerHour: 500 },
      });
      assert.strictEqual(o2Add.status, 403);

      const o2Edit = await apiReq(`/api/owner/venues/${mrVenueId}/resources/${net1.id}`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${owner2Token}` },
        body: { pricePerHour: 1 },
      });
      assert.strictEqual(o2Edit.status, 403);

      const o2Maint = await apiReq(`/api/owner/venues/${mrVenueId}/resources/${net1.id}/maintenance`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${owner2Token}` },
        body: { enabled: true },
      });
      assert.strictEqual(o2Maint.status, 403);

      const o2Del = await apiReq(`/api/owner/venues/${mrVenueId}/resources/${net1.id}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${owner2Token}` },
      });
      assert.strictEqual(o2Del.status, 403);

      // Cross-venue resource usage rejected (404): booking createdVenueId with mrVenueId's net1
      const crossVenueBook = await apiReq('/api/bookings', {
        method: 'POST',
        headers: { Authorization: `Bearer ${playerToken}`, 'x-forwarded-for': '198.51.100.67' },
        body: {
          venueId: createdVenueId,
          resourceId: net1.id,
          sportSlug: 'cricket',
          date: getFutureIstDate(11),
          startHour: 10,
          hours: 1,
          playerName: 'Cross Venue',
          playerPhone: '9876543226',
          playersCount: 4,
          paymentMethod: 'pay_at_venue',
        },
      });
      assert.strictEqual(crossVenueBook.status, 404);
    });

    // =====================================================
    // SR1 - SR10: SPORT / RESOURCE VALIDATION REGRESSION TESTS
    // =====================================================
    const srDate = getFutureIstDate(12);
    const allMrResources = await store.getVenueResources(mrVenueId, true);
    const srCricketNet1 = allMrResources.find((r) => r.name === 'Net 1');
    const srCricketNet2 = allMrResources.find((r) => r.name === 'Net 2');
    const srBadmintonCourt1 = allMrResources.find((r) => r.name === 'Court 1');
    assert.ok(srCricketNet1 && srCricketNet2 && srBadmintonCourt1, 'Multi-sport venue resources must exist');

    // Add two football turfs to mrVenueId (mrVenueId offers cricket, badminton, football)
    const f1Res = await apiReq(`/api/owner/venues/${mrVenueId}/resources`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${owner1Token}` },
      body: { name: 'Turf 1', sportSlug: 'football', pricePerHour: 1400, weekendPricePerHour: 1600 },
    });
    const f2Res = await apiReq(`/api/owner/venues/${mrVenueId}/resources`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${owner1Token}` },
      body: { name: 'Turf 2', sportSlug: 'football', pricePerHour: 1600, weekendPricePerHour: 1800 },
    });
    assert.strictEqual(f1Res.status, 201);
    assert.strictEqual(f2Res.status, 201);
    const srFootballTurf1 = f1Res.body.data;
    const srFootballTurf2 = f2Res.body.data;

    await testCase('SR1: Cricket booking with a cricket net succeeds (201)', async () => {
      const res = await apiReq('/api/bookings', {
        method: 'POST',
        headers: { Authorization: `Bearer ${playerToken}`, 'x-forwarded-for': '198.51.100.71' },
        body: {
          venueId: mrVenueId,
          resourceId: srCricketNet1.id,
          sportSlug: 'cricket',
          date: srDate,
          startHour: 7,
          hours: 1,
          playerName: 'SR Cricket Player',
          playerPhone: '9876543301',
          playersCount: 6,
          paymentMethod: 'pay_at_venue',
        },
      });
      assert.strictEqual(res.status, 201);
      assert.strictEqual(res.body.data.sportSlug, 'cricket');
      assert.strictEqual(res.body.data.resourceId, srCricketNet1.id);
    });

    await testCase('SR2: Badminton booking with a badminton court succeeds (201)', async () => {
      const res = await apiReq('/api/bookings', {
        method: 'POST',
        headers: { Authorization: `Bearer ${playerToken}`, 'x-forwarded-for': '198.51.100.72' },
        body: {
          venueId: mrVenueId,
          resourceId: srBadmintonCourt1.id,
          sportSlug: 'badminton',
          date: srDate,
          startHour: 7,
          hours: 1,
          playerName: 'SR Badminton Player',
          playerPhone: '9876543302',
          playersCount: 4,
          paymentMethod: 'pay_at_venue',
        },
      });
      assert.strictEqual(res.status, 201);
      assert.strictEqual(res.body.data.sportSlug, 'badminton');
      assert.strictEqual(res.body.data.resourceId, srBadmintonCourt1.id);
    });

    await testCase('SR3: Cricket booking using a badminton court rejected (400) in HTTP, JSON store, and PostgresStore', async () => {
      const res = await apiReq('/api/bookings', {
        method: 'POST',
        headers: { Authorization: `Bearer ${playerToken}`, 'x-forwarded-for': '198.51.100.73' },
        body: {
          venueId: mrVenueId,
          resourceId: srBadmintonCourt1.id,
          sportSlug: 'cricket',
          date: srDate,
          startHour: 8,
          hours: 1,
          playerName: 'Mismatch Cricket',
          playerPhone: '9876543303',
          playersCount: 4,
          paymentMethod: 'pay_at_venue',
        },
      });
      assert.strictEqual(res.status, 400);
      assert.ok(String(res.body.error).toLowerCase().includes('badminton'));

      // Direct atomic store-level enforcement (JSON store)
      const jsonDirect = await store.createBookingAtomic(
        mrVenueId,
        (v, r) => ({
          id: `bkg_mismatch_${Date.now()}`,
          bookingRef: 'BMG-MIS1',
          userId: playerUser.id,
          userEmail: playerUser.email,
          venueId: v.id,
          venueName: v.name,
          venueArea: v.area,
          resourceId: r.id,
          resourceName: r.name,
          sportSlug: 'cricket',
          sportName: 'Cricket',
          date: srDate,
          startHour: 8,
          endHour: 9,
          hours: 1,
          playerName: 'Direct JSON',
          playerPhone: '9876543303',
          playersCount: 4,
          amount: r.pricePerHour,
          status: 'confirmed',
          paymentStatus: 'unpaid',
          paymentMethod: 'pay_at_venue',
          createdAt: new Date().toISOString(),
        }),
        srBadmintonCourt1.id,
        'cricket'
      );
      assert.strictEqual(jsonDirect.ok, false);
      assert.strictEqual(jsonDirect.status, 400);

      // Direct atomic store-level enforcement (PostgresStore mock)
      const { PostgresStore } = require('../dist/db/postgresStore.js');
      const pgStore = new PostgresStore('postgresql://localhost:5432/book_my_game_sr_unit');
      pgStore.pool = {
        connect: async () => ({
          query: async (sql) => {
            const s = sql.replace(/\s+/g, ' ').trim();
            if (s.includes('FROM venues WHERE id = $1')) {
              return {
                rowCount: 1,
                rows: [{
                  id: 'ven_pg_sr',
                  owner_id: owner1User.id,
                  name: 'PG SR Arena',
                  slug: 'pg-sr-arena',
                  city: 'Kurnool',
                  area: 'Budhawarpet',
                  address: 'Main',
                  description: 'PG',
                  price_per_hour: 600,
                  open_hour: 6,
                  close_hour: 22,
                  is_indoor: false,
                  is_featured: false,
                  is_active: true,
                  amenities: [],
                  images: [],
                  sports: ['cricket', 'badminton'],
                  rating: 5,
                  review_count: 0,
                  cancellation_policy: 'Std',
                  is_verified: true,
                  verification_status: 'verified',
                  is_commission_blocked: false,
                  created_at: new Date().toISOString(),
                }],
              };
            }
            if (s.includes('FROM venue_resources WHERE id = $1')) {
              return {
                rowCount: 1,
                rows: [{
                  id: 'res_pg_badm',
                  venue_id: 'ven_pg_sr',
                  name: 'Badminton Court 1',
                  sport_slug: 'badminton',
                  price_per_hour: 500,
                  is_active: true,
                  status: 'active',
                  maintenance_windows: [],
                  created_at: new Date().toISOString(),
                }],
              };
            }
            return { rowCount: 0, rows: [] };
          },
          release: () => {},
        }),
      };
      const pgMismatch = await pgStore.createBookingAtomic(
        'ven_pg_sr',
        (v, r) => ({
          id: 'bkg_pg_mis',
          bookingRef: 'BMG-PGM1',
          userId: playerUser.id,
          userEmail: playerUser.email,
          venueId: v.id,
          venueName: v.name,
          venueArea: v.area,
          resourceId: r.id,
          resourceName: r.name,
          sportSlug: 'cricket',
          sportName: 'Cricket',
          date: srDate,
          startHour: 8,
          endHour: 9,
          hours: 1,
          playerName: 'PG Mismatch',
          playerPhone: '9876543303',
          playersCount: 4,
          amount: 525,
          status: 'confirmed',
          paymentStatus: 'unpaid',
          paymentMethod: 'pay_at_venue',
          createdAt: new Date().toISOString(),
        }),
        'res_pg_badm',
        'cricket'
      );
      assert.strictEqual(pgMismatch.ok, false);
      assert.strictEqual(pgMismatch.status, 400);
    });

    await testCase('SR4: Badminton booking using a cricket net is rejected (400)', async () => {
      const res = await apiReq('/api/bookings', {
        method: 'POST',
        headers: { Authorization: `Bearer ${playerToken}`, 'x-forwarded-for': '198.51.100.74' },
        body: {
          venueId: mrVenueId,
          resourceId: srCricketNet1.id,
          sportSlug: 'badminton',
          date: srDate,
          startHour: 9,
          hours: 1,
          playerName: 'Mismatch Badminton',
          playerPhone: '9876543304',
          playersCount: 2,
          paymentMethod: 'pay_at_venue',
        },
      });
      assert.strictEqual(res.status, 400);
      assert.ok(String(res.body.error).toLowerCase().includes('cricket'));
    });

    await testCase('SR5: Football booking using a cricket net is rejected (400), while football turf succeeds (201)', async () => {
      const badFoot = await apiReq('/api/bookings', {
        method: 'POST',
        headers: { Authorization: `Bearer ${playerToken}`, 'x-forwarded-for': '198.51.100.75' },
        body: {
          venueId: mrVenueId,
          resourceId: srCricketNet1.id,
          sportSlug: 'football',
          date: srDate,
          startHour: 10,
          hours: 1,
          playerName: 'Mismatch Football',
          playerPhone: '9876543305',
          playersCount: 10,
          paymentMethod: 'pay_at_venue',
        },
      });
      assert.strictEqual(badFoot.status, 400);

      const badOnCourt = await apiReq('/api/bookings', {
        method: 'POST',
        headers: { Authorization: `Bearer ${playerToken}`, 'x-forwarded-for': '198.51.100.75' },
        body: {
          venueId: mrVenueId,
          resourceId: srBadmintonCourt1.id,
          sportSlug: 'football',
          date: srDate,
          startHour: 10,
          hours: 1,
          playerName: 'Mismatch Football 2',
          playerPhone: '9876543305',
          playersCount: 10,
          paymentMethod: 'pay_at_venue',
        },
      });
      assert.strictEqual(badOnCourt.status, 400);

      const goodFoot = await apiReq('/api/bookings', {
        method: 'POST',
        headers: { Authorization: `Bearer ${playerToken}`, 'x-forwarded-for': '198.51.100.75' },
        body: {
          venueId: mrVenueId,
          resourceId: srFootballTurf1.id,
          sportSlug: 'football',
          date: srDate,
          startHour: 10,
          hours: 1,
          playerName: 'Football OK',
          playerPhone: '9876543305',
          playersCount: 10,
          paymentMethod: 'pay_at_venue',
        },
      });
      assert.strictEqual(goodFoot.status, 201);
      assert.strictEqual(goodFoot.body.data.resourceId, srFootballTurf1.id);
    });

    await testCase('SR6: Owner cannot create a resource for a sport not offered by the venue (400)', async () => {
      const badCreate = await apiReq(`/api/owner/venues/${mrVenueId}/resources`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${owner1Token}` },
        body: { name: 'Olympic Pool', sportSlug: 'swimming', pricePerHour: 900 },
      });
      assert.strictEqual(badCreate.status, 400);

      const emptySportCreate = await apiReq(`/api/owner/venues/${mrVenueId}/resources`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${owner1Token}` },
        body: { name: 'Blank Sport Turf', sportSlug: '', pricePerHour: 900 },
      });
      assert.strictEqual(emptySportCreate.status, 400);
    });

    await testCase('SR7: Owner cannot edit a resource into an unsupported sport or strip offered sport cleanly (400)', async () => {
      const badEdit = await apiReq(`/api/owner/venues/${mrVenueId}/resources/${srCricketNet1.id}`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${owner1Token}` },
        body: { sportSlug: 'pickleball' },
      });
      assert.strictEqual(badEdit.status, 400);

      // Venue cannot drop 'football' while Turf 1 is assigned to football
      const stripSport = await apiReq(`/api/owner/venues/${mrVenueId}`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${owner1Token}` },
        body: { sports: ['cricket', 'badminton'] },
      });
      assert.strictEqual(stripSport.status, 400);
    });

    await testCase('SR8: Changing sports filters resources accurately & blocks booking when sport lacks active resources', async () => {
      const resourcesList = (await apiReq(`/api/venues/${mrVenueId}/resources`)).body.data;
      const filterBySport = (sport) =>
        resourcesList.filter((r) => !r.sportSlug || r.sportSlug.toLowerCase() === sport.toLowerCase());

      const cricketRes = filterBySport('cricket');
      const badmintonRes = filterBySport('badminton');
      const footballRes = filterBySport('football');
      const swimmingRes = filterBySport('swimming');

      assert.ok(cricketRes.length >= 3 && cricketRes.every((r) => !r.sportSlug || r.sportSlug === 'cricket'));
      assert.ok(badmintonRes.length >= 2 && badmintonRes.every((r) => !r.sportSlug || r.sportSlug === 'badminton'));
      assert.ok(footballRes.length >= 2 && footballRes.every((r) => !r.sportSlug || r.sportSlug === 'football'));
      assert.strictEqual(swimmingRes.length, 0);

      // Verify newly auto-selected resource returns distinct slot availability/price for each sport
      const cricketSlots = (await apiReq(`/api/venues/${mrVenueId}/slots?date=${srDate}&resourceId=${cricketRes[0].id}`)).body.data;
      const badmintonSlots = (await apiReq(`/api/venues/${mrVenueId}/slots?date=${srDate}&resourceId=${badmintonRes[0].id}`)).body.data;
      assert.ok(cricketSlots.length > 0 && badmintonSlots.length > 0);

      // Verify SlotBookingModal source strictly contains sport filtering & active-resource selection
      const modalSrc = fs.readFileSync(
        path.resolve(__dirname, '..', '..', 'frontend', 'src', 'components', 'SlotBookingModal.tsx'),
        'utf-8'
      );
      assert.ok(modalSrc.includes('filteredResources'), 'SlotBookingModal must compute filteredResources by selectedSport');
      assert.ok(modalSrc.includes('normalizedSelectedSport'), 'SlotBookingModal must filter resources using normalizedSelectedSport');
    });

    await testCase('SR9: Existing simultaneous booking functionality across sports & turfs stays intact', async () => {
      const simDate = getFutureIstDate(13);
      const [simFoot1, simFoot2, simBadm, simCricket] = await Promise.all([
        apiReq('/api/bookings', {
          method: 'POST',
          headers: { Authorization: `Bearer ${playerToken}`, 'x-forwarded-for': '198.51.100.76' },
          body: {
            venueId: mrVenueId,
            resourceId: srFootballTurf1.id,
            sportSlug: 'football',
            date: simDate,
            startHour: 14,
            hours: 1,
            playerName: 'Sim Foot 1',
            playerPhone: '9876543306',
            playersCount: 10,
            paymentMethod: 'pay_at_venue',
          },
        }),
        apiReq('/api/bookings', {
          method: 'POST',
          headers: { Authorization: `Bearer ${player2Token}`, 'x-forwarded-for': '198.51.100.77' },
          body: {
            venueId: mrVenueId,
            resourceId: srFootballTurf2.id,
            sportSlug: 'football',
            date: simDate,
            startHour: 14,
            hours: 1,
            playerName: 'Sim Foot 2',
            playerPhone: '9876543307',
            playersCount: 10,
            paymentMethod: 'pay_at_venue',
          },
        }),
        apiReq('/api/bookings', {
          method: 'POST',
          headers: { Authorization: `Bearer ${playerToken}`, 'x-forwarded-for': '198.51.100.78' },
          body: {
            venueId: mrVenueId,
            resourceId: srBadmintonCourt1.id,
            sportSlug: 'badminton',
            date: simDate,
            startHour: 14,
            hours: 1,
            playerName: 'Sim Badm',
            playerPhone: '9876543308',
            playersCount: 4,
            paymentMethod: 'pay_at_venue',
          },
        }),
        apiReq('/api/bookings', {
          method: 'POST',
          headers: { Authorization: `Bearer ${player2Token}`, 'x-forwarded-for': '198.51.100.79' },
          body: {
            venueId: mrVenueId,
            resourceId: srCricketNet2.id,
            sportSlug: 'cricket',
            date: simDate,
            startHour: 14,
            hours: 1,
            playerName: 'Sim Cricket',
            playerPhone: '9876543309',
            playersCount: 6,
            paymentMethod: 'pay_at_venue',
          },
        }),
      ]);
      assert.strictEqual(simFoot1.status, 201);
      assert.strictEqual(simFoot2.status, 201);
      assert.strictEqual(simBadm.status, 201);
      assert.strictEqual(simCricket.status, 201);
    });

    await testCase('SR10: Resource-specific pricing and 5% commission calculations stay exact across sports', async () => {
      let weekdayDate = getFutureIstDate(14);
      while ([0, 6].includes(new Date(`${weekdayDate}T12:00:00Z`).getUTCDay())) {
        weekdayDate = getFutureIstDate(15);
      }

      // Football Turf 2 = ₹1600 -> 5% = ₹80 -> ₹1680 total
      const footBk = await apiReq('/api/bookings', {
        method: 'POST',
        headers: { Authorization: `Bearer ${playerToken}`, 'x-forwarded-for': '198.51.100.80' },
        body: {
          venueId: mrVenueId,
          resourceId: srFootballTurf2.id,
          sportSlug: 'football',
          date: weekdayDate,
          startHour: 12,
          hours: 1,
          playerName: 'Commission Check Foot',
          playerPhone: '9876543310',
          playersCount: 10,
          paymentMethod: 'pay_at_venue',
        },
      });
      assert.strictEqual(footBk.status, 201);
      assert.strictEqual(footBk.body.data.baseAmount, 1600);
      assert.strictEqual(footBk.body.data.platformCommission, 80);
      assert.strictEqual(footBk.body.data.amount, 1680);

      // Badminton Court 1 = ₹500 -> 5% = ₹25 -> ₹525 total
      const badmBk = await apiReq('/api/bookings', {
        method: 'POST',
        headers: { Authorization: `Bearer ${player2Token}`, 'x-forwarded-for': '198.51.100.81' },
        body: {
          venueId: mrVenueId,
          resourceId: srBadmintonCourt1.id,
          sportSlug: 'badminton',
          date: weekdayDate,
          startHour: 12,
          hours: 1,
          playerName: 'Commission Check Badm',
          playerPhone: '9876543311',
          playersCount: 4,
          paymentMethod: 'pay_at_venue',
        },
      });
      assert.strictEqual(badmBk.status, 201);
      assert.strictEqual(badmBk.body.data.baseAmount, 500);
      assert.strictEqual(badmBk.body.data.platformCommission, 25);
      assert.strictEqual(badmBk.body.data.amount, 525);
    });

    // =====================================================
    // LP1 - LP4: WITH LIGHTS & WITHOUT LIGHTS (WEEKDAY + WEEKEND) PRICING TESTS
    // =====================================================
    const lightsResCreate = await apiReq(`/api/owner/venues/${mrVenueId}/resources`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${owner1Token}` },
      body: {
        name: 'Lights Turf Pro',
        sportSlug: 'football',
        pricePerHour: 800,
        weekendPricePerHour: 1000,
        withLightsPricePerHour: 1100,
        weekendWithLightsPricePerHour: 1300,
      },
    });
    assert.strictEqual(lightsResCreate.status, 201);
    const lightsTurf = lightsResCreate.body.data;
    assert.strictEqual(lightsTurf.withLightsPricePerHour, 1100);
    assert.strictEqual(lightsTurf.weekendWithLightsPricePerHour, 1300);

    let lpWeekday = getFutureIstDate(16);
    while ([0, 6].includes(new Date(`${lpWeekday}T12:00:00Z`).getUTCDay())) {
      lpWeekday = getFutureIstDate(17);
    }
    let lpWeekend = getFutureIstDate(16);
    for (let d = 16; d < 25; d++) {
      const candidate = getFutureIstDate(d);
      if ([0, 6].includes(new Date(`${candidate}T12:00:00Z`).getUTCDay())) {
        lpWeekend = candidate;
        break;
      }
    }

    await testCase('LP1: Slot availability returns distinct weekday/weekend prices with and without lights', async () => {
      const wdNoLights = await apiReq(
        `/api/venues/${mrVenueId}/slots?date=${lpWeekday}&resourceId=${lightsTurf.id}&withLights=false`
      );
      const wdLights = await apiReq(
        `/api/venues/${mrVenueId}/slots?date=${lpWeekday}&resourceId=${lightsTurf.id}&withLights=true`
      );
      const wkNoLights = await apiReq(
        `/api/venues/${mrVenueId}/slots?date=${lpWeekend}&resourceId=${lightsTurf.id}&withLights=false`
      );
      const wkLights = await apiReq(
        `/api/venues/${mrVenueId}/slots?date=${lpWeekend}&resourceId=${lightsTurf.id}&withLights=true`
      );

      assert.strictEqual(wdNoLights.body.data[0].price, 800);
      assert.strictEqual(wdNoLights.body.data[0].withoutLightsPrice, 800);
      assert.strictEqual(wdNoLights.body.data[0].withLightsPrice, 1100);
      assert.strictEqual(wdLights.body.data[0].price, 1100);

      assert.strictEqual(wkNoLights.body.data[0].price, 1000);
      assert.strictEqual(wkNoLights.body.data[0].withoutLightsPrice, 1000);
      assert.strictEqual(wkNoLights.body.data[0].withLightsPrice, 1300);
      assert.strictEqual(wkLights.body.data[0].price, 1300);
    });

    await testCase('LP2: Booking totals & 5% commission match all 4 tiers (weekday/weekend x without/with lights)', async () => {
      const makeLpBook = (date, startHour, withLights, ipSuffix) =>
        apiReq('/api/bookings', {
          method: 'POST',
          headers: { Authorization: `Bearer ${playerToken}`, 'x-forwarded-for': `198.51.100.${ipSuffix}` },
          body: {
            venueId: mrVenueId,
            resourceId: lightsTurf.id,
            sportSlug: 'football',
            date,
            startHour,
            hours: 1,
            withLights,
            playerName: 'Lights Tester',
            playerPhone: '9876543390',
            playersCount: 10,
            paymentMethod: 'pay_at_venue',
          },
        });

      const bWdNo = await makeLpBook(lpWeekday, 7, false, 90);
      assert.strictEqual(bWdNo.status, 201);
      assert.strictEqual(bWdNo.body.data.withLights, false);
      assert.strictEqual(bWdNo.body.data.baseAmount, 800);
      assert.strictEqual(bWdNo.body.data.platformCommission, 40);
      assert.strictEqual(bWdNo.body.data.amount, 840);

      const bWdYes = await makeLpBook(lpWeekday, 19, true, 91);
      assert.strictEqual(bWdYes.status, 201);
      assert.strictEqual(bWdYes.body.data.withLights, true);
      assert.strictEqual(bWdYes.body.data.baseAmount, 1100);
      assert.strictEqual(bWdYes.body.data.platformCommission, 55);
      assert.strictEqual(bWdYes.body.data.amount, 1155);

      const bWkNo = await makeLpBook(lpWeekend, 8, false, 92);
      assert.strictEqual(bWkNo.status, 201);
      assert.strictEqual(bWkNo.body.data.withLights, false);
      assert.strictEqual(bWkNo.body.data.baseAmount, 1000);
      assert.strictEqual(bWkNo.body.data.platformCommission, 50);
      assert.strictEqual(bWkNo.body.data.amount, 1050);

      const bWkYes = await makeLpBook(lpWeekend, 20, true, 93);
      assert.strictEqual(bWkYes.status, 201);
      assert.strictEqual(bWkYes.body.data.withLights, true);
      assert.strictEqual(bWkYes.body.data.baseAmount, 1300);
      assert.strictEqual(bWkYes.body.data.platformCommission, 65);
      assert.strictEqual(bWkYes.body.data.amount, 1365);
    });

    await testCase('LP3: Owner validation rejects invalid lights prices & live edits apply to new bookings', async () => {
      const badCreate = await apiReq(`/api/owner/venues/${mrVenueId}/resources`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${owner1Token}` },
        body: { name: 'Bad Lights Resource', sportSlug: 'football', pricePerHour: 700, withLightsPricePerHour: -50 },
      });
      assert.strictEqual(badCreate.status, 400);

      const badEdit = await apiReq(`/api/owner/venues/${mrVenueId}/resources/${lightsTurf.id}`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${owner1Token}` },
        body: { weekendWithLightsPricePerHour: 0 },
      });
      assert.strictEqual(badEdit.status, 400);

      const okEdit = await apiReq(`/api/owner/venues/${mrVenueId}/resources/${lightsTurf.id}`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${owner1Token}` },
        body: { withLightsPricePerHour: 1200, weekendWithLightsPricePerHour: 1400 },
      });
      assert.strictEqual(okEdit.status, 200);
      assert.strictEqual(okEdit.body.data.withLightsPricePerHour, 1200);
      assert.strictEqual(okEdit.body.data.weekendWithLightsPricePerHour, 1400);

      const updatedSlots = await apiReq(
        `/api/venues/${mrVenueId}/slots?date=${lpWeekend}&resourceId=${lightsTurf.id}&withLights=true`
      );
      assert.strictEqual(updatedSlots.body.data[0].price, 1400);
    });

    await testCase('LP4: Razorpay payment verification & full refund on With-Lights booking reverses exact 5% commission', async () => {
      const commStart = (await store.getVenueById(mrVenueId)).unpaidCommission;
      // Weekend With Lights now ₹1400 -> 5% commission = ₹70 -> total ₹1470
      const bkCreate = await apiReq('/api/bookings', {
        method: 'POST',
        headers: { Authorization: `Bearer ${playerToken}`, 'x-forwarded-for': '198.51.100.94' },
        body: {
          venueId: mrVenueId,
          resourceId: lightsTurf.id,
          sportSlug: 'football',
          date: lpWeekend,
          startHour: 21,
          hours: 1,
          withLights: true,
          playerName: 'Rzp Lights Player',
          playerPhone: '9876543391',
          playersCount: 10,
          paymentMethod: 'razorpay',
        },
      });
      assert.strictEqual(bkCreate.status, 201);
      const bk = bkCreate.body.data;
      assert.strictEqual(bk.withLights, true);
      assert.strictEqual(bk.baseAmount, 1400);
      assert.strictEqual(bk.platformCommission, 70);
      assert.strictEqual(bk.amount, 1470);

      const orderId = `order_lp_${Date.now()}`;
      const payId = `pay_lp_${Date.now()}`;
      const stored = await store.getBookingById(bk.id);
      stored.razorpayOrderId = orderId;
      await store.saveBookingUpdates(stored);
      const sig = crypto.createHmac('sha256', TEST_RZP_SECRET).update(`${orderId}|${payId}`).digest('hex');

      const verifyRes = await apiReq('/api/payments/verify', {
        method: 'POST',
        headers: { Authorization: `Bearer ${playerToken}`, 'x-forwarded-for': '198.51.100.94' },
        body: { bookingId: bk.id, razorpay_order_id: orderId, razorpay_payment_id: payId, razorpay_signature: sig },
      });
      assert.strictEqual(verifyRes.status, 200);
      assert.strictEqual((await store.getVenueById(mrVenueId)).unpaidCommission, commStart + 70);

      try {
        setRazorpayRequestHandlerForTests(async () => ({
          ok: true,
          status: 200,
          data: { id: 'rfnd_lp_full', status: 'processed', amount: 147000, currency: 'INR', payment_id: payId },
        }));
        const rf = await apiReq('/api/payments/refund', {
          method: 'POST',
          headers: { Authorization: `Bearer ${owner1Token}`, 'x-forwarded-for': '198.51.100.94' },
          body: { bookingId: bk.id, amount: 1470 },
        });
        assert.strictEqual(rf.status, 200);
        assert.strictEqual(rf.body.data.commissionReversed, 70);
        assert.strictEqual((await store.getVenueById(mrVenueId)).unpaidCommission, commStart);
      } finally {
        setRazorpayRequestHandlerForTests(null);
      }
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
