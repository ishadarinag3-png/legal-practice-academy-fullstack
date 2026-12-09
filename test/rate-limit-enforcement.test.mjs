import test from 'node:test';
import assert from 'node:assert/strict';
import { call, paymentCtx, authedCtx } from './helpers/flow.mjs';
import { handle as chapter } from '../api/content/chapter/[n].js';
import { handle as contentIndex } from '../api/content/index.js';
import { handle as createOrder } from '../api/payments/create-order.js';
import { handle as verify } from '../api/payments/verify.js';

// B2: the rate limit must be enforced IN the production handlers, not
// only in the helper. These tests call handle() with a real FakeDb
// (which backs the rate_limits table) and drive each endpoint past its
// published limit. No fake is injected around the limit itself.

const IP = '203.0.113.11';

test('rate-limit enforcement: the 61st chapter request from one IP is 429', async () => {
  const { ctx } = await paymentCtx();
  let last;
  for (let i = 0; i < 61; i += 1) {
    last = await call(chapter, ctx, { method: 'GET', headers: { 'x-forwarded-for': IP }, query: { n: '1' }, body: undefined });
  }
  assert.equal(last.status, 429);
  assert.equal(last.body.error, 'rate_limited');
  assert.ok(last.headers['retry-after'] >= 1, 'a Retry-After is returned');
});

test('rate-limit enforcement: the 61st content-index request from one IP is 429', async () => {
  const { ctx } = await paymentCtx();
  let last;
  for (let i = 0; i < 61; i += 1) {
    last = await call(contentIndex, ctx, { method: 'GET', headers: { 'x-forwarded-for': IP }, query: {}, body: undefined });
  }
  assert.equal(last.status, 429);
  assert.equal(last.body.error, 'rate_limited');
});

test('rate-limit enforcement: the 11th create-order from one IP is 429 (10/min)', async () => {
  const { ctx, cookie } = await paymentCtx();
  let last;
  for (let i = 0; i < 11; i += 1) {
    last = await call(createOrder, ctx, { method: 'POST', headers: { cookie, 'x-forwarded-for': IP }, query: {}, body: {} });
  }
  assert.equal(last.status, 429, JSON.stringify(last.body));
  assert.equal(last.body.error, 'rate_limited');
});

test('rate-limit enforcement: the 61st verify from one IP is 429 (60/min)', async () => {
  const { ctx, cookie } = await paymentCtx();
  let last;
  for (let i = 0; i < 61; i += 1) {
    last = await call(verify, ctx, {
      method: 'POST', headers: { cookie, 'x-forwarded-for': IP }, query: {},
      body: { razorpay_order_id: 'order_nope', razorpay_payment_id: 'pay_nope', razorpay_signature: '00' },
    });
  }
  assert.equal(last.status, 429);
  assert.equal(last.body.error, 'rate_limited');
});

test('rate-limit enforcement: limits are per IP — another IP is unaffected', async () => {
  const { ctx } = await paymentCtx();
  for (let i = 0; i < 60; i += 1) {
    await call(chapter, ctx, { method: 'GET', headers: { 'x-forwarded-for': IP }, query: { n: '1' }, body: undefined });
  }
  const other = await call(chapter, ctx, { method: 'GET', headers: { 'x-forwarded-for': '198.51.100.9' }, query: { n: '1' }, body: undefined });
  assert.equal(other.status, 200);
});

test('rate-limit enforcement: an authenticated user still has the 100/min per-user cap on create-order', async () => {
  // The per-IP cap (10) is hit first for one IP, so this test uses a fresh
  // IP per call and relies on the per-user helper: 100 create-orders from
  // one user must pass, the 101st is 429.
  const { ctx, cookie } = await paymentCtx();
  let last;
  for (let i = 0; i < 101; i += 1) {
    last = await call(createOrder, ctx, {
      method: 'POST', headers: { cookie, 'x-forwarded-for': `203.0.113.${100 + (i % 50)}` }, query: {}, body: {},
    });
  }
  assert.equal(last.status, 429, JSON.stringify(last.body));
  assert.equal(last.body.error, 'rate_limited');
  void authedCtx;
});
