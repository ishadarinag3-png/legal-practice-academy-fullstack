import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { call, paymentCtx, createVerifiedUser, verifyUserEmail, signinAs, fakeRazorpay, TEST_PAYMENT_CONFIG } from './helpers/flow.mjs';
import { handle as createOrder } from '../api/payments/create-order.js';
import { handle as verify } from '../api/payments/verify.js';
import { handle as webhook } from '../api/payments/webhook.js';

// Merged tree (review B2/B5, §2 C-5e): Phase 1 handler style, camelCase user
// shape, rate limits enforced, signature verified before the already-paid
// early return (N4), payment + unlock in one db.transaction().

const KEY_SECRET = TEST_PAYMENT_CONFIG.razorpayKeySecret;
const WEBHOOK_SECRET = TEST_PAYMENT_CONFIG.razorpayWebhookSecret;

function orderReq(cookie, extra = {}) {
  return { method: 'POST', headers: { cookie, 'x-forwarded-for': '203.0.113.7' }, query: {}, body: {}, ...extra };
}

function verifyReq(cookie, body, extra = {}) {
  return { method: 'POST', headers: { cookie, 'x-forwarded-for': '203.0.113.7' }, query: {}, body, ...extra };
}

function signature(orderId, paymentId) {
  return crypto.createHmac('sha256', KEY_SECRET).update(`${orderId}|${paymentId}`).digest('hex');
}

async function makeOrder(ctx, cookie) {
  const res = await call(createOrder, ctx, orderReq(cookie));
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body;
}

function webhookReq(event, { sign = true, rawOverride = null } = {}) {
  const raw = rawOverride ?? Buffer.from(JSON.stringify(event), 'utf8');
  const headers = { 'x-forwarded-for': '203.0.113.7' };
  if (sign) headers['x-razorpay-signature'] = crypto.createHmac('sha256', WEBHOOK_SECRET).update(raw).digest('hex');
  return { method: 'POST', headers, query: {}, body: undefined, rawBody: raw };
}

// --- create-order ----------------------------------------------------------

test('create-order: verified buyer gets a 201 with the price from the DB (₹999)', async () => {
  const { ctx, cookie } = await paymentCtx();
  const res = await call(createOrder, ctx, orderReq(cookie));
  assert.equal(res.status, 201);
  assert.equal(res.body.order_id, 'order_test_1');
  assert.equal(res.body.amount, 99900);
  assert.equal(res.body.currency, 'INR');
  assert.equal(res.body.key_id, 'rzp_test_ab12');
  assert.equal(res.body.product, 'all-phases-2-20');
  assert.equal(ctx.db.tables.orders.length, 1);
  assert.equal(ctx.db.tables.orders[0].status, 'created');
});

test('create-order: a client-supplied amount is ignored — the price always comes from the DB', async () => {
  const { ctx, cookie } = await paymentCtx();
  const res = await call(createOrder, ctx, orderReq(cookie, { body: { amount: 100, product: 'all-phases-2-20' } }));
  assert.equal(res.status, 201);
  assert.equal(res.body.amount, 99900);
  assert.equal(ctx.razorpay.calls[0].opts.amount, 99900);
});

test('create-order: anonymous is 401, unverified email is 403 email_not_verified (B5)', async () => {
  const { ctx } = await paymentCtx();
  assert.equal((await call(createOrder, ctx, orderReq(''))).status, 401);
  const unv = await paymentCtx({ verify: false, email: 'unverified@example.in' });
  const res = await call(createOrder, unv.ctx, orderReq(unv.cookie));
  assert.equal(res.status, 403);
  assert.equal(res.body.error, 'email_not_verified');
  assert.equal(unv.ctx.db.tables.orders.length, 0, 'no order is created for an unverified buyer');
});

test('create-order: an already-unlocked buyer gets 409 already_unlocked', async () => {
  const { ctx, db, cookie, user } = await paymentCtx();
  const product = db.tables.products[0];
  db.seed('unlocks', { user_id: user.id, product_id: product.id, order_id: null, granted_by: 'admin', revoked_at: null });
  const res = await call(createOrder, ctx, orderReq(cookie));
  assert.equal(res.status, 409);
  assert.equal(res.body.error, 'already_unlocked');
});

test('create-order: a foreign Origin is rejected', async () => {
  const { ctx, cookie } = await paymentCtx();
  ctx.config.appUrl = 'https://legal-practice-academy-preview.vercel.app';
  const res = await call(createOrder, ctx, orderReq(cookie, { headers: { cookie, origin: 'https://evil.example.com' } }));
  assert.equal(res.status, 403);
  assert.equal(res.body.error, 'bad_origin');
});

test('create-order: GET is 405', async () => {
  const { ctx, cookie } = await paymentCtx();
  const res = await call(createOrder, ctx, { method: 'GET', headers: { cookie }, query: {}, body: undefined });
  assert.equal(res.status, 405);
});

// --- verify ----------------------------------------------------------------

test('verify: a genuine payment unlocks the buyer, records one payment row and sends a receipt', async () => {
  const { ctx, db, cookie, sent } = await paymentCtx();
  const order = await makeOrder(ctx, cookie);
  const res = await call(verify, ctx, verifyReq(cookie, {
    razorpay_order_id: order.order_id, razorpay_payment_id: 'pay_test_1', razorpay_signature: signature(order.order_id, 'pay_test_1'),
  }));
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.unlocked, ['all-phases-2-20']);
  assert.equal(db.tables.payments.length, 1);
  assert.equal(db.tables.payments[0].status, 'captured');
  assert.equal(db.tables.unlocks.length, 1);
  assert.equal(db.tables.orders[0].status, 'paid');
  assert.ok(sent.some((m) => m.to === 'buyer@example.in'), 'a receipt email was sent to the buyer');
});

test('verify: repeating the same genuine verify is idempotent — still one payment, one unlock (N4 order: signature first)', async () => {
  const { ctx, db, cookie } = await paymentCtx();
  const order = await makeOrder(ctx, cookie);
  const body = {
    razorpay_order_id: order.order_id, razorpay_payment_id: 'pay_test_1', razorpay_signature: signature(order.order_id, 'pay_test_1'),
  };
  assert.equal((await call(verify, ctx, verifyReq(cookie, body))).status, 200);
  assert.equal((await call(verify, ctx, verifyReq(cookie, body))).status, 200);
  assert.equal(db.tables.payments.length, 1);
  assert.equal(db.tables.unlocks.length, 1);
});

test('verify: a tampered signature is 400 invalid_signature and unlocks NOTHING — even for an already-paid order (N4)', async () => {
  const { ctx, db, cookie } = await paymentCtx();
  const order = await makeOrder(ctx, cookie);
  const good = {
    razorpay_order_id: order.order_id, razorpay_payment_id: 'pay_test_1', razorpay_signature: signature(order.order_id, 'pay_test_1'),
  };
  assert.equal((await call(verify, ctx, verifyReq(cookie, good))).status, 200);
  // The order is now paid. A forged signature must still be rejected, not
  // answered with the idempotent success.
  const forged = { ...good, razorpay_signature: 'deadbeef' };
  const res = await call(verify, ctx, verifyReq(cookie, forged));
  assert.equal(res.status, 400);
  assert.equal(res.body.error, 'invalid_signature');
  assert.equal(db.tables.payments.length, 1);
  assert.equal(db.tables.unlocks.length, 1);
});

test('verify: wrong amount is 400 amount_mismatch, not-captured is 400 payment_not_captured', async () => {
  const { ctx, cookie } = await paymentCtx();
  ctx.razorpay = fakeRazorpay({
    fetchPayments: {
      pay_wrong_amount: { id: 'pay_wrong_amount', order_id: 'order_test_1', amount: 100, currency: 'INR', method: 'card', status: 'captured' },
      pay_authorized: { id: 'pay_authorized', order_id: 'order_test_1', amount: 99900, currency: 'INR', method: 'card', status: 'authorized' },
    },
  });
  const order = await makeOrder(ctx, cookie);
  const wrong = await call(verify, ctx, verifyReq(cookie, {
    razorpay_order_id: order.order_id, razorpay_payment_id: 'pay_wrong_amount', razorpay_signature: signature(order.order_id, 'pay_wrong_amount'),
  }));
  assert.equal(wrong.status, 400);
  assert.equal(wrong.body.error, 'amount_mismatch');
  const auth = await call(verify, ctx, verifyReq(cookie, {
    razorpay_order_id: order.order_id, razorpay_payment_id: 'pay_authorized', razorpay_signature: signature(order.order_id, 'pay_authorized'),
  }));
  assert.equal(auth.status, 400);
  assert.equal(auth.body.error, 'payment_not_captured');
  assert.equal(ctx.db.tables.unlocks.length, 0);
});

test('verify: an unresolvable payment is 502 payment_lookup_failed (the webhook can still unlock later)', async () => {
  const { ctx, cookie } = await paymentCtx();
  const order = await makeOrder(ctx, cookie);
  const res = await call(verify, ctx, verifyReq(cookie, {
    razorpay_order_id: order.order_id, razorpay_payment_id: 'pay_missing', razorpay_signature: signature(order.order_id, 'pay_missing'),
  }));
  assert.equal(res.status, 502);
  assert.equal(res.body.error, 'payment_lookup_failed');
  assert.equal(ctx.db.tables.unlocks.length, 0);
});

test('verify: another user’s order is 403 order_not_yours; unknown order is 404; bad body is 400', async () => {
  const { ctx, cookie, sent } = await paymentCtx();
  const order = await makeOrder(ctx, cookie);
  await createVerifiedUser(ctx, { email: 'other@example.in', password: 'correct horse battery staple' });
  // Verify the SECOND user's email: take the token from the most recent
  // verify-email mail (the first mail in `sent` belongs to the buyer).
  const { handle: verifyEmail } = await import('../api/auth/verify-email.js');
  const mails = sent.filter((m) => m.text && m.text.includes('verify-email'));
  const token = mails[mails.length - 1].text.match(/token=([0-9a-f]+)/)[1];
  await call(verifyEmail, ctx, { method: 'GET', headers: {}, query: { token }, body: undefined });
  const other = await signinAs(ctx, { email: 'other@example.in', password: 'correct horse battery staple' });
  const res = await call(verify, ctx, verifyReq(other.cookie, {
    razorpay_order_id: order.order_id, razorpay_payment_id: 'pay_test_1', razorpay_signature: signature(order.order_id, 'pay_test_1'),
  }));
  assert.equal(res.status, 403);
  assert.equal(res.body.error, 'order_not_yours');
  const missing = await call(verify, ctx, verifyReq(cookie, {
    razorpay_order_id: 'order_nope', razorpay_payment_id: 'pay_test_1', razorpay_signature: signature('order_nope', 'pay_test_1'),
  }));
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error, 'order_not_found');
  const bad = await call(verify, ctx, verifyReq(cookie, { razorpay_order_id: 'x' }));
  assert.equal(bad.status, 400);
});

// --- webhook ---------------------------------------------------------------

test('webhook: payment.captured unlocks the buyer; a replay changes nothing', async () => {
  const { ctx, db, cookie, sent } = await paymentCtx();
  const order = await makeOrder(ctx, cookie);
  const event = {
    event: 'payment.captured',
    payload: { payment: { entity: { id: 'pay_hook_1', order_id: order.order_id, amount: 99900, method: 'upi', status: 'captured' } } },
  };
  const first = await call(webhook, ctx, webhookReq(event));
  assert.equal(first.status, 200);
  assert.equal(first.body.processed, 'payment.captured');
  assert.equal(db.tables.payments.length, 1);
  assert.equal(db.tables.unlocks.length, 1);
  assert.equal(db.tables.orders[0].status, 'paid');
  assert.ok(sent.some((m) => m.to === 'buyer@example.in'));
  const replay = await call(webhook, ctx, webhookReq(event));
  assert.equal(replay.status, 200);
  assert.equal(db.tables.payments.length, 1, 'the replay must not create a second payment row');
  assert.equal(db.tables.unlocks.length, 1, 'the replay must not create a second unlock row');
});

test('webhook: a bad or missing signature is 401 and records nothing', async () => {
  const { ctx, db, cookie } = await paymentCtx();
  const order = await makeOrder(ctx, cookie);
  const event = {
    event: 'payment.captured',
    payload: { payment: { entity: { id: 'pay_hook_1', order_id: order.order_id, amount: 99900, method: 'upi', status: 'captured' } } },
  };
  const raw = Buffer.from(JSON.stringify(event), 'utf8');
  const bad = await call(webhook, ctx, {
    method: 'POST', headers: { 'x-razorpay-signature': 'deadbeef' }, query: {}, body: undefined, rawBody: raw,
  });
  assert.equal(bad.status, 401);
  assert.equal(bad.body.error, 'invalid_signature');
  const missing = await call(webhook, ctx, {
    method: 'POST', headers: {}, query: {}, body: undefined, rawBody: raw,
  });
  assert.equal(missing.status, 401);
  assert.equal(missing.body.error, 'missing_signature');
  assert.equal(db.tables.payments.length, 0);
  assert.equal(db.tables.unlocks.length, 0);
});

test('webhook: payment.failed marks the order failed; refund.processed revokes the unlock', async () => {
  const { ctx, db, cookie } = await paymentCtx();
  const order = await makeOrder(ctx, cookie);
  const failed = await call(webhook, ctx, webhookReq({
    event: 'payment.failed',
    payload: { payment: { entity: { id: 'pay_hook_2', order_id: order.order_id, amount: 99900, status: 'failed' } } },
  }));
  assert.equal(failed.status, 200);
  assert.equal(failed.body.processed, 'payment.failed');
  assert.equal(db.tables.orders[0].status, 'failed');
  // Pay it properly, then refund it.
  const captured = await call(webhook, ctx, webhookReq({
    event: 'payment.captured',
    payload: { payment: { entity: { id: 'pay_hook_3', order_id: order.order_id, amount: 99900, method: 'upi', status: 'captured' } } },
  }));
  assert.equal(captured.status, 200);
  assert.equal(db.tables.unlocks.length, 1);
  const refund = await call(webhook, ctx, webhookReq({
    event: 'refund.processed',
    payload: { payment: { entity: { id: 'pay_hook_3', amount: 99900 } } },
  }));
  assert.equal(refund.status, 200);
  assert.equal(refund.body.processed, 'refund.processed');
  assert.equal(db.tables.payments[0].status, 'refunded');
  assert.equal(db.tables.orders[0].status, 'refunded');
  assert.ok(db.tables.unlocks[0].revoked_at, 'the unlock is revoked on refund');
});

test('webhook: unknown events and unknown orders answer 200 and are ignored; malformed JSON is 400', async () => {
  const { ctx, db } = await paymentCtx();
  const unknown = await call(webhook, ctx, webhookReq({ event: 'order.paid', payload: {} }));
  assert.equal(unknown.status, 200);
  assert.equal(unknown.body.ignored, 'order.paid');
  const noOrder = await call(webhook, ctx, webhookReq({
    event: 'payment.captured',
    payload: { payment: { entity: { id: 'pay_hook_9', order_id: 'order_nope', amount: 99900, method: 'upi', status: 'captured' } } },
  }));
  assert.equal(noOrder.status, 200);
  assert.equal(noOrder.body.ignored, 'unknown_order');
  assert.equal(db.tables.payments.length, 0);
  const badJson = await call(webhook, ctx, webhookReq(null, { rawOverride: Buffer.from('{not json', 'utf8') }));
  assert.equal(badJson.status, 400);
  assert.equal(badJson.body.error, 'invalid_json');
});
