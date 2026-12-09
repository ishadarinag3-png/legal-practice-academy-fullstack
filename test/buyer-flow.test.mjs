import test from 'node:test';
import assert from 'node:assert/strict';
import { call, makeCtx, createVerifiedUser, verifyUserEmail, signinAs, paymentCtx, TEST_PAYMENT_CONFIG, fakeRazorpay } from './helpers/flow.mjs';
import { handle as createOrder } from '../api/payments/create-order.js';
import { handle as signup } from '../api/auth/signup.js';

// B5 regression: Phase 1's auth returns a camelCase user (emailVerifiedAt)
// and Phase 2's create-order read the snake_case field (email_verified_at),
// so EVERY real buyer would have hit 403 email_not_verified. This test
// walks the whole buyer flow — sign-up → verify → sign-in → create-order —
// through the real handlers, and would have caught the mismatch.

test('buyer flow: sign-up → verify → sign-in → create-order returns 201, not 403', async () => {
  const { ctx, db, sent } = makeCtx();
  db.seed('products', { slug: 'all-phases-2-20', name: 'All Phases 2–20', price_paise: 99900, currency: 'INR', description: '', active: true });
  ctx.config = { ...ctx.config, ...TEST_PAYMENT_CONFIG };
  ctx.razorpay = fakeRazorpay({});

  // 1. Sign up.
  const signupRes = await call(signup, ctx, {
    method: 'POST', headers: {}, query: {},
    body: { email: 'newbuyer@example.in', password: 'correct horse battery staple', displayName: 'New Buyer' },
  });
  assert.equal(signupRes.status, 201);
  // The user shape the API returns is camelCase — this is the shape
  // create-order must read.
  assert.ok(signupRes.body.user.emailVerifiedAt == null, 'a fresh user is unverified');
  assert.equal('email_verified_at' in signupRes.body.user, false, 'no snake_case field leaks into the user shape');

  // 2. Verify the email via the link the signup mail carried.
  const verifyRes = await verifyUserEmail(ctx, sent);
  assert.equal(verifyRes.status, 200);

  // 3. Sign in.
  const { res: signinRes, cookie } = await signinAs(ctx, { email: 'newbuyer@example.in', password: 'correct horse battery staple' });
  assert.equal(signinRes.status, 200);
  assert.equal(signinRes.body.user.emailVerified, true, 'the signed-in user is verified');
  assert.ok(cookie, 'a session cookie was issued');

  // 4. Create the order — the step that 403'd every buyer before the fix.
  const orderRes = await call(createOrder, ctx, {
    method: 'POST', headers: { cookie, 'x-forwarded-for': '203.0.113.8' }, query: {}, body: {},
  });
  assert.equal(orderRes.status, 201, JSON.stringify(orderRes.body));
  assert.equal(orderRes.body.amount, 99900);
  assert.equal(orderRes.body.product, 'all-phases-2-20');
});

test('buyer flow: the same flow WITHOUT verifying the email is 403 email_not_verified', async () => {
  const { ctx, db } = makeCtx();
  db.seed('products', { slug: 'all-phases-2-20', name: 'All Phases 2–20', price_paise: 99900, currency: 'INR', description: '', active: true });
  ctx.config = { ...ctx.config, ...TEST_PAYMENT_CONFIG };
  ctx.razorpay = fakeRazorpay({});
  await createVerifiedUser(ctx, { email: 'lazy@example.in', password: 'correct horse battery staple' });
  const { cookie } = await signinAs(ctx, { email: 'lazy@example.in', password: 'correct horse battery staple' });
  const res = await call(createOrder, ctx, {
    method: 'POST', headers: { cookie, 'x-forwarded-for': '203.0.113.9' }, query: {}, body: {},
  });
  assert.equal(res.status, 403);
  assert.equal(res.body.error, 'email_not_verified');
});

test('buyer flow: paymentCtx buyer is a verified user in the canonical shape', async () => {
  const { ctx, cookie } = await paymentCtx();
  const res = await call(createOrder, ctx, {
    method: 'POST', headers: { cookie, 'x-forwarded-for': '203.0.113.10' }, query: {}, body: {},
  });
  assert.equal(res.status, 201);
});
