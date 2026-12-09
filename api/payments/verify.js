// POST /api/payments/verify — the browser forwards Razorpay Checkout's
// answer (order id, payment id, signature) and the SERVER checks it.
// The browser is never trusted: a forged callback cannot unlock anything
// because the Key Secret lives only on the server.
// Checks, in order: rate limit → session → order exists → order belongs
// to this user → HMAC-SHA256 signature (order_id|payment_id) → already-paid
// idempotent answer → payment is really captured at Razorpay → captured
// amount equals the order amount. Only then is the payment recorded and
// the unlock granted (one transaction; replays are no-ops). The webhook
// remains the source of truth — if this step fails after a real payment,
// the webhook still unlocks the buyer.
// Merged tree (review B2/B5, §2, N4): Phase 1 handler style; camelCase user
// shape (user.displayName); rate limit enforced per IP before the session
// check; the signature is verified BEFORE the already-paid early return,
// so an unchecked payment_id is never echoed back.

import { vercelAdapter } from '../_lib/vercel.js';
import { ok, ApiError, checkOrigin, clientIp } from '../_lib/http.js';
import { parseBody, verifyBodySchema } from '../_lib/validate.js';
import { getSessionUser } from '../_lib/auth.js';
import { getProduct, findOrderByRazorpayId, recordPaymentAndUnlock, PRODUCT_SLUG } from '../_lib/payments.js';
import { getPaymentConfig, createRazorpayClient, verifyPaymentSignature } from '../_lib/razorpay.js';
import { receiptEmail } from '../_lib/email.js';
import { checkVerifyRateLimit } from '../_lib/rate-limit.js';
import { audit } from '../_lib/audit.js';

export async function handle(ctx, req) {
  if ((req.method || 'GET').toUpperCase() !== 'POST') {
    throw new ApiError(405, 'method_not_allowed', 'Use POST to verify a payment.');
  }
  checkOrigin(ctx, req);
  await checkVerifyRateLimit(ctx.db, clientIp(req));
  const user = await getSessionUser(ctx.db, req);
  if (!user) throw new ApiError(401, 'unauthorized', 'Sign in to complete the payment.');
  const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = parseBody(
    verifyBodySchema,
    req.body ?? {},
  );

  const order = await findOrderByRazorpayId(ctx.db, razorpay_order_id);
  if (!order) throw new ApiError(404, 'order_not_found', 'No such order.');
  if (order.user_id !== user.id) {
    throw new ApiError(403, 'order_not_yours', 'This order belongs to a different account.');
  }
  const config = getPaymentConfig(ctx);
  // N4: verify the signature FIRST, then return the idempotent answer.
  if (
    !verifyPaymentSignature(
      { orderId: razorpay_order_id, paymentId: razorpay_payment_id, signature: razorpay_signature },
      config.keySecret,
    )
  ) {
    await audit(ctx.db, {
      actorUserId: user.id,
      action: 'payment_signature_rejected',
      targetType: 'order',
      targetId: order.id,
      detail: { razorpay_order_id, razorpay_payment_id },
    });
    throw new ApiError(400, 'invalid_signature', 'The payment signature did not verify. No unlock was granted.');
  }
  if (order.status === 'paid') {
    // Already recorded (the webhook may have landed first). Idempotent.
    return ok({ ok: true, unlocked: [PRODUCT_SLUG], order_id: razorpay_order_id, payment_id: razorpay_payment_id });
  }
  const razorpay = ctx.razorpay ?? (await createRazorpayClient(config));
  let rzpPayment;
  try {
    rzpPayment = await razorpay.payments.fetch(razorpay_payment_id);
  } catch {
    throw new ApiError(
      502,
      'payment_lookup_failed',
      'Could not confirm the payment with Razorpay just now. If the payment succeeded, the webhook will unlock you — check again shortly.',
    );
  }
  if (!rzpPayment || rzpPayment.status !== 'captured') {
    throw new ApiError(400, 'payment_not_captured', 'The payment was not captured. No unlock was granted.');
  }
  if (Number(rzpPayment.amount) !== Number(order.amount_paise)) {
    throw new ApiError(400, 'amount_mismatch', 'The captured amount does not match the order amount. No unlock was granted.');
  }
  const product = await getProduct(ctx.db, PRODUCT_SLUG);
  await recordPaymentAndUnlock(ctx.db, {
    userId: user.id,
    productId: product.id,
    order,
    payment: {
      razorpay_payment_id,
      amount_paise: Number(rzpPayment.amount),
      method: rzpPayment.method ?? null,
      raw_payload: rzpPayment,
    },
  });
  // Receipt email — best effort; a failed send never fails the unlock.
  try {
    await ctx.mailer.send({
      to: user.email,
      ...receiptEmail({
        name: user.displayName,
        orderId: order.razorpay_order_id,
        paymentId: razorpay_payment_id,
        amountPaise: order.amount_paise,
        mode: config.mode,
      }),
    });
  } catch {
    /* email must never break a payment */
  }
  return ok({ ok: true, unlocked: [PRODUCT_SLUG], order_id: razorpay_order_id, payment_id: razorpay_payment_id });
}

export default vercelAdapter(handle);
