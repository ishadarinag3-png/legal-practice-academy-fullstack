import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  razorpayConfig,
  verifyCheckoutSignature,
  verifyWebhookSignature,
  RAZORPAY_TEST_CARDS,
  RAZORPAY_TEST_UPI,
} from '../api/_lib/razorpay.js';

test('razorpay guard: mode and key prefix must agree, or boot fails loudly', () => {
  assert.doesNotThrow(() => razorpayConfig({ RAZORPAY_MODE: 'test', RAZORPAY_KEY_ID: 'rzp_test_abc' }));
  assert.doesNotThrow(() => razorpayConfig({ RAZORPAY_MODE: 'live', RAZORPAY_KEY_ID: 'rzp_live_abc' }));
  assert.throws(() => razorpayConfig({ RAZORPAY_MODE: 'test', RAZORPAY_KEY_ID: 'rzp_live_abc' }), /does not match/);
  assert.throws(() => razorpayConfig({ RAZORPAY_MODE: 'live', RAZORPAY_KEY_ID: 'rzp_test_abc' }), /does not match/);
  assert.throws(() => razorpayConfig({ RAZORPAY_MODE: 'sandbox' }), /must be "test" or "live"/);
});

test('razorpay: checkout signature verifies a genuine callback and rejects a forgery', () => {
  const keySecret = 'test-secret';
  const orderId = 'order_ABC123';
  const paymentId = 'pay_XYZ789';
  const signature = crypto.createHmac('sha256', keySecret).update(`${orderId}|${paymentId}`).digest('hex');
  assert.equal(verifyCheckoutSignature({ orderId, paymentId, signature, keySecret }), true);
  assert.equal(verifyCheckoutSignature({ orderId, paymentId, signature: 'deadbeef', keySecret }), false);
  assert.equal(verifyCheckoutSignature({ orderId, paymentId: 'pay_OTHER', signature, keySecret }), false);
});

test('razorpay: webhook signature is HMAC-SHA256 of the RAW body', () => {
  const webhookSecret = 'whsec-test';
  const rawBody = '{"event":"payment.captured","payload":{}}';
  const signature = crypto.createHmac('sha256', webhookSecret).update(rawBody).digest('hex');
  assert.equal(verifyWebhookSignature({ rawBody, signature, webhookSecret }), true);
  // Re-serialised JSON with different spacing must NOT verify (raw body rule).
  const reserialised = '{"event": "payment.captured", "payload": {}}';
  assert.equal(verifyWebhookSignature({ rawBody: reserialised, signature, webhookSecret }), false);
});

test('razorpay: test instruments match Razorpay docs as read 2026-12-09 (NV4)', () => {
  assert.equal(RAZORPAY_TEST_CARDS.visaDomestic, '4100280000001007');
  assert.equal(RAZORPAY_TEST_CARDS.mastercardDomestic, '5500670000001002');
  assert.equal(RAZORPAY_TEST_UPI.success, 'success@razorpay');
  assert.equal(RAZORPAY_TEST_UPI.failure, 'failure@razorpay');
});

test('razorpay: BOTH published test-card sets are recorded (verifier F5 — 4111 IS a listed domestic Visa card)', () => {
  // Hosted/web-integration set (razorpay.com/docs/payments/payment-gateway/
  // web-integration/hosted/integration-steps, crawled 2026-12-09 14:58 UTC):
  assert.equal(RAZORPAY_TEST_CARDS.visaDomestic, '4100280000001007');
  assert.equal(RAZORPAY_TEST_CARDS.mastercardDomestic, '5500670000001002');
  // Standard-integration set (razorpay.com/docs/payments/international-payments/
  // outward-remittances/standard-integration/test-integration, crawled 2026-12-09 15:00 UTC):
  assert.equal(RAZORPAY_TEST_CARDS.visaDomesticStandard, '4111111111111111');
  assert.equal(RAZORPAY_TEST_CARDS.mastercardDomesticStandard, '5267318187975449');
  // The two international cards (5555…4444, 4012…1881) appear on both pages.
  assert.equal(RAZORPAY_TEST_CARDS.visaInternational, '4012888888881881');
  assert.equal(RAZORPAY_TEST_CARDS.mastercardInternational, '5555555555554444');
});

test('razorpay: getPaymentConfig requires all three secrets (N15)', async () => {
  const { getPaymentConfig } = await import('../api/_lib/razorpay.js');
  assert.throws(() => getPaymentConfig({}), /RAZORPAY_KEY_ID/);
  assert.throws(() => getPaymentConfig({ razorpayKeyId: 'rzp_test_ab12' }), /RAZORPAY_KEY_SECRET/);
  const cfg = getPaymentConfig({ config: {
    razorpayKeyId: 'rzp_test_ab12', razorpayKeySecret: 's3cret', razorpayWebhookSecret: 'whsec',
  } });
  assert.equal(cfg.keyId, 'rzp_test_ab12');
});

test('razorpay: createRazorpayClient returns a usable client, verifyPaymentSignature is an alias', async () => {
  const { createRazorpayClient, verifyPaymentSignature, verifyCheckoutSignature } = await import('../api/_lib/razorpay.js');
  const client = await createRazorpayClient({ keyId: 'rzp_test_ab12', keySecret: 's3cret' });
  assert.equal(typeof client.orders.create, 'function');
  const crypto2 = await import('node:crypto');
  const sig = crypto2.createHmac('sha256', 's3cret').update('order_1|pay_1').digest('hex');
  assert.equal(verifyPaymentSignature({ orderId: 'order_1', paymentId: 'pay_1', signature: sig }, 's3cret'), true);
  assert.equal(verifyCheckoutSignature({ orderId: 'order_1', paymentId: 'pay_1', signature: sig, keySecret: 's3cret' }), true);
});
