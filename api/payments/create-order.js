// POST /api/payments/create-order — the server creates the Razorpay
// order. The price is read from the `products` table (₹999 = 99,900
// paise). The request body is IGNORED entirely: a browser can never set
// the price, the product, or the user — those all come from the server
// and the session. Only the Razorpay Key ID goes back to the browser;
// the Key Secret never leaves the server.
// Requires: a session AND a verified email (a buyer must be reachable
// for receipts and refunds). Already-unlocked users get 409 and no new
// order is created (no double-charge path).
// Merged tree (review B2/B5, §2): rewritten onto Phase 1's handler style
// (handle(ctx, req) + vercelAdapter). The user shape is Phase 1's
// camelCase — user.emailVerifiedAt, NOT email_verified_at (the Phase 2
// field name would 403 every real buyer). Rate limits are ENFORCED here
// with Phase 1's DB-backed helpers (per-IP before auth, per-user after),
// not via the Phase 2 deps hook that production never wired.

import { vercelAdapter } from '../_lib/vercel.js';
import { ok, ApiError, checkOrigin, clientIp } from '../_lib/http.js';
import { getSessionUser, hasUnlock } from '../_lib/auth.js';
import { getProduct, PRODUCT_SLUG } from '../_lib/payments.js';
import { getPaymentConfig, createRazorpayClient } from '../_lib/razorpay.js';
import { checkCreateOrderRateLimit, checkUserRateLimit } from '../_lib/rate-limit.js';

export async function handle(ctx, req) {
  if ((req.method || 'GET').toUpperCase() !== 'POST') {
    throw new ApiError(405, 'method_not_allowed', 'Use POST to create an order.');
  }
  checkOrigin(ctx, req);
  await checkCreateOrderRateLimit(ctx.db, clientIp(req));
  const user = await getSessionUser(ctx.db, req);
  if (!user) throw new ApiError(401, 'unauthorized', 'Sign in to unlock phases 2–20.');
  await checkUserRateLimit(ctx.db, user.id);
  // Canonical user shape is camelCase (B5). A verified buyer MUST pass here.
  if (!user.emailVerifiedAt) {
    throw new ApiError(403, 'email_not_verified', 'Verify your email before paying, so we can send your receipt and reach you about refunds.');
  }
  const config = getPaymentConfig(ctx);
  const product = await getProduct(ctx.db, PRODUCT_SLUG);
  if (!product || !product.active) {
    throw new ApiError(500, 'product_unavailable', 'The unlock product is not available right now.');
  }
  if (await hasUnlock(ctx.db, user.id, product.slug)) {
    throw new ApiError(409, 'already_unlocked', 'You already have access to all of phases 2–20.');
  }
  // The price comes from the products table. Nothing in the request
  // body is read — not the amount, not the product, not the user.
  const razorpay = ctx.razorpay ?? (await createRazorpayClient(config));
  const rzpOrder = await razorpay.orders.create({
    amount: product.price_paise,
    currency: product.currency,
    receipt: `lpa-${user.id.slice(0, 8)}-${Date.now()}`,
    notes: { product: product.slug, user_id: user.id },
  });
  const { rows } = await ctx.db.query(
    `INSERT INTO orders (user_id, product_id, razorpay_order_id, amount_paise, currency, status)
     VALUES ($1, $2, $3, $4, $5, 'created')
     RETURNING id, razorpay_order_id, amount_paise, currency, status, created_at`,
    [user.id, product.id, rzpOrder.id, product.price_paise, product.currency],
  );
  return ok(
    {
      order_id: rzpOrder.id,
      amount: product.price_paise,
      currency: product.currency,
      key_id: config.keyId,
      receipt: rows[0].id,
      product: product.slug,
    },
    201,
  );
}

export default vercelAdapter(handle);
