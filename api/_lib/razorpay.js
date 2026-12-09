// razorpay.js — Razorpay helpers (ARCHITECTURE.md §8).
// Phase 1 only needs the mode/key guard and the two signature verifiers;
// the payment endpoints (create-order, verify, webhook) are Worker D's
// Phase 2 work and live in api/payments/*.js. This module is shared infra
// so both phases agree on one guard and one verification method.
// Mode/key-prefix guard: the server refuses to boot if the mode and the key
// prefix disagree (live keys with mode=test, or test keys with mode=live).

import crypto from 'node:crypto';

export function razorpayConfig(env = process.env) {
  const mode = env.RAZORPAY_MODE || 'test';
  const keyId = env.RAZORPAY_KEY_ID || '';
  const keySecret = env.RAZORPAY_KEY_SECRET || '';
  const webhookSecret = env.RAZORPAY_WEBHOOK_SECRET || '';
  if (!['test', 'live'].includes(mode)) {
    throw new Error(`RAZORPAY_MODE must be "test" or "live", got "${mode}".`);
  }
  if (keyId) {
    const expectedPrefix = mode === 'test' ? 'rzp_test_' : 'rzp_live_';
    if (!keyId.startsWith(expectedPrefix)) {
      throw new Error(
        `RAZORPAY_KEY_ID does not match RAZORPAY_MODE=${mode}: expected a key starting with ${expectedPrefix}.`,
      );
    }
  }
  return { mode, keyId, keySecret, webhookSecret };
}

export function assertRazorpayConfigured(config) {
  if (!config.keyId || !config.keySecret) {
    throw new Error('Razorpay is not configured (RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET).');
  }
}

// Checkout signature: HMAC-SHA256(key_secret, order_id + "|" + payment_id).
// Compared with timingSafeEqual so a forged callback cannot unlock anything.
export function verifyCheckoutSignature({ orderId, paymentId, signature, keySecret }) {
  if (!orderId || !paymentId || !signature || !keySecret) return false;
  const expected = crypto
    .createHmac('sha256', keySecret)
    .update(`${orderId}|${paymentId}`)
    .digest('hex');
  try {
    return crypto.timingSafeEqual(Buffer.from(expected, 'utf8'), Buffer.from(signature, 'utf8'));
  } catch {
    return false;
  }
}

// Webhook signature: HMAC-SHA256 of the RAW request body (not re-serialised
// JSON), keyed with the webhook secret (a separate secret from the API key).
export function verifyWebhookSignature({ rawBody, signature, webhookSecret }) {
  if (!rawBody || !signature || !webhookSecret) return false;
  const expected = crypto.createHmac('sha256', webhookSecret).update(rawBody).digest('hex');
  try {
    return crypto.timingSafeEqual(Buffer.from(expected, 'utf8'), Buffer.from(signature, 'utf8'));
  } catch {
    return false;
  }
}

// Test-mode test instruments. Razorpay publishes DIFFERENT test-card sets
// on different docs pages for different integration paths (review §9,
// verified 2026-12-09):
//   - Hosted / web-integration page
//     (razorpay.com/docs/payments/payment-gateway/web-integration/hosted/integration-steps):
//     Visa 4100 2800 0000 1007, Mastercard 5500 6700 0000 1002,
//     RuPay 6527 6589 0000 1005, Diners 3608 2800 0910 07, Amex 3402 5600 0401 007.
//   - Standard Integration test page
//     (razorpay.com/docs/payments/international-payments/outward-remittances/standard-integration/test-integration):
//     domestic Visa 4111 1111 1111 1111, domestic Mastercard 5267 3181 8797 5449,
//     international 5555 5555 5555 4444 and 4012 8888 8888 1881.
// Both sets are genuine Razorpay test cards; neither page is "the" list.
// Use the set for the integration path being tested, and re-check Razorpay's
// docs on the day of integration — the only proof that matters is a
// successful test-mode purchase (BUILD-PLAN 2.6), still NOT VERIFIED
// (no test keys exist yet). UPI on both pages: success@razorpay / failure@razorpay.
// The earlier NV4 blanket claim ("4111 does not appear in Razorpay's current
// docs") was overstated and is corrected here and in docs/VERIFICATION-NV.md.
export const RAZORPAY_TEST_CARDS = {
  // Hosted / web-integration page set.
  visaDomestic: '4100280000001007',
  mastercardDomestic: '5500670000001002',
  rupay: '6527658900001005',
  diners: '36082800091007',
  amex: '340256000401007',
  visaInternational: '4012888888881881',
  mastercardInternational: '5555555555554444',
  // Standard Integration test page set.
  visaDomesticStandard: '4111111111111111',
  mastercardDomesticStandard: '5267318187975449',
};
export const RAZORPAY_TEST_UPI = { success: 'success@razorpay', failure: 'failure@razorpay' };

// Payment-endpoint config: all three Razorpay secrets are required before
// any payment endpoint runs. This is deliberately stricter than
// razorpayConfig() (which tolerates missing keys for non-payment code paths
// — see review nit N15: non-payment endpoints must never import the payment
// config at module load; they do not).
export function getPaymentConfig(ctx) {
  const c = ctx.config || {};
  const mode = c.razorpayMode || process.env.RAZORPAY_MODE || 'test';
  const keyId = c.razorpayKeyId || process.env.RAZORPAY_KEY_ID || '';
  const keySecret = c.razorpayKeySecret || process.env.RAZORPAY_KEY_SECRET || '';
  const webhookSecret = c.razorpayWebhookSecret || process.env.RAZORPAY_WEBHOOK_SECRET || '';
  if (!keyId || !keySecret || !webhookSecret) {
    throw new Error(
      'Razorpay is not configured: RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET and RAZORPAY_WEBHOOK_SECRET must all be set (see .env.example).',
    );
  }
  const expectedPrefix = mode === 'test' ? 'rzp_test_' : 'rzp_live_';
  if (!keyId.startsWith(expectedPrefix)) {
    throw new Error(
      `Razorpay mode/key mismatch: RAZORPAY_MODE is '${mode}' but the Key ID does not start with '${expectedPrefix}'.`,
    );
  }
  return { mode, keyId, keySecret, webhookSecret, appUrl: c.appUrl || null };
}

// Razorpay SDK client factory (Phase 2's createRazorpayClient, kept on the
// Phase 1 module). Imported lazily by payment handlers so non-payment code
// never loads the SDK at module scope.
export async function createRazorpayClient(config) {
  const { default: Razorpay } = await import('razorpay');
  return new Razorpay({ key_id: config.keyId, key_secret: config.keySecret });
}

// Alias with the Phase 2 call shape ({orderId, paymentId, signature}, keySecret).
export function verifyPaymentSignature({ orderId, paymentId, signature }, keySecret) {
  return verifyCheckoutSignature({ orderId, paymentId, signature, keySecret });
}

// Positional webhook verifier with the Phase 2 call shape
// (rawBody, signature, webhookSecret) — same HMAC over the raw bytes.
export function verifyWebhookSignatureBytes(rawBody, signature, webhookSecret) {
  return verifyWebhookSignature({ rawBody, signature, webhookSecret });
}
