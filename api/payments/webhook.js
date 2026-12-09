// POST /api/payments/webhook — Razorpay's webhook, the SOURCE OF TRUTH
// for payments (ARCHITECTURE.md §8.2 step 6). It is what unlocks a buyer
// who closed the tab after paying, because the browser callback never
// arrives in that case.
//
// Security, in order:
//   1. The raw request body is read as bytes — `req.body` is NEVER
//      trusted for the signature. The adapter (api/_lib/vercel.js) reads
//      the stream once and passes the exact bytes as req.rawBody.
//      Parsing and re-serialising would change the bytes the signature
//      covers, so a re-serialised body fails closed (401), never passes.
//   2. The X-Razorpay-Signature header is checked with HMAC-SHA256 over
//      those exact bytes, keyed with the WEBHOOK SECRET (a different
//      secret from the API key). A bad or missing signature is 401 and
//      nothing is recorded.
//   3. Only then is the JSON parsed and the event routed.
// Events handled: payment.captured (record payment + unlock, one
// transaction), payment.failed (mark the order failed), refund.processed
// (revoke the unlock, mark payment + order refunded). Everything else
// answers 200 and is ignored. Replays answer 200 and change nothing:
// idempotency is enforced by the database's unique constraints.
// Rate limiting: EXEMPT by design (review B2) — this is server-to-server
// from Razorpay, and idempotency is its protection. No Origin check either:
// Razorpay is not the site's origin.
// Merged tree (review §2): Phase 1 handler style; payment recording runs
// on ctx.db.transaction().

import { vercelAdapter } from '../_lib/vercel.js';
import { ok, ApiError } from '../_lib/http.js';
import { getProduct, findOrderByRazorpayId, findPaymentByRazorpayId, recordPaymentAndUnlock } from '../_lib/payments.js';
import { getPaymentConfig, verifyWebhookSignatureBytes } from '../_lib/razorpay.js';
import { receiptEmail } from '../_lib/email.js';
import { audit } from '../_lib/audit.js';

export async function handle(ctx, req) {
  if ((req.method || 'GET').toUpperCase() !== 'POST') {
    throw new ApiError(405, 'method_not_allowed', 'Use POST for the webhook.');
  }
  const signature = req.headers?.['x-razorpay-signature'];
  if (!signature) {
    throw new ApiError(401, 'missing_signature', 'Missing X-Razorpay-Signature header.');
  }
  const raw = req.rawBody ?? null;
  if (!raw || raw.length === 0) {
    throw new ApiError(400, 'unreadable_body', 'Could not read the request body.');
  }
  const config = getPaymentConfig(ctx);
  if (!verifyWebhookSignatureBytes(raw, signature, config.webhookSecret)) {
    try {
      await audit(ctx.db, {
        actorUserId: null,
        action: 'webhook_signature_rejected',
        targetType: 'webhook',
        targetId: null,
        detail: { bytes: raw.length },
      });
    } catch {
      /* audit must never break the 401 */
    }
    throw new ApiError(401, 'invalid_signature', 'The webhook signature did not verify.');
  }
  let event;
  try {
    event = JSON.parse(raw.toString('utf8'));
  } catch {
    throw new ApiError(400, 'invalid_json', 'Request body is not valid JSON.');
  }
  const type = event?.event;
  const entity = event?.payload?.payment?.entity;

  if (type === 'payment.captured') {
    if (!entity?.id || !entity?.order_id) {
      return ok({ ok: true, ignored: 'missing_payment_entity' });
    }
    const order = await findOrderByRazorpayId(ctx.db, entity.order_id);
    if (!order) {
      await audit(ctx.db, {
        actorUserId: null,
        action: 'webhook_unknown_order',
        targetType: 'order',
        targetId: null,
        detail: { razorpay_order_id: entity.order_id, razorpay_payment_id: entity.id },
      });
      return ok({ ok: true, ignored: 'unknown_order' });
    }
    if (Number(entity.amount) !== Number(order.amount_paise)) {
      await audit(ctx.db, {
        actorUserId: null,
        action: 'webhook_amount_mismatch',
        targetType: 'order',
        targetId: order.id,
        detail: { razorpay_order_id: entity.order_id, razorpay_payment_id: entity.id, amount: entity.amount, expected: order.amount_paise },
      });
      return ok({ ok: true, ignored: 'amount_mismatch' });
    }
    const product = await getProduct(ctx.db);
    const result = await recordPaymentAndUnlock(ctx.db, {
      userId: order.user_id,
      productId: product.id,
      order,
      payment: {
        razorpay_payment_id: entity.id,
        amount_paise: Number(entity.amount),
        method: entity.method ?? null,
        raw_payload: entity,
      },
    });
    if (result.paymentCreated) {
      // Receipt email — best effort; never fails the webhook response.
      try {
        const { rows } = await ctx.db.query('SELECT email, display_name FROM users WHERE id = $1', [order.user_id]);
        const buyer = rows[0];
        if (buyer?.email) {
          await ctx.mailer.send({
            to: buyer.email,
            ...receiptEmail({
              name: buyer.display_name,
              orderId: order.razorpay_order_id,
              paymentId: entity.id,
              amountPaise: order.amount_paise,
              mode: config.mode,
            }),
          });
        }
      } catch {
        /* email must never break a webhook */
      }
    }
    return ok({ ok: true, processed: 'payment.captured', ...result });
  }

  if (type === 'payment.failed') {
    if (entity?.order_id) {
      await ctx.db.query(
        `UPDATE orders SET status = 'failed' WHERE razorpay_order_id = $1 AND status = 'created'`,
        [entity.order_id],
      );
    }
    return ok({ ok: true, processed: 'payment.failed' });
  }

  if (type === 'refund.processed') {
    if (!entity?.id) {
      return ok({ ok: true, ignored: 'missing_payment_entity' });
    }
    const payment = await findPaymentByRazorpayId(ctx.db, entity.id);
    if (!payment) {
      return ok({ ok: true, ignored: 'unknown_payment' });
    }
    await ctx.db.query(`UPDATE payments SET status = 'refunded' WHERE id = $1`, [payment.id]);
    await ctx.db.query(
      `UPDATE unlocks SET revoked_at = now(), revoked_reason = $1 WHERE order_id = $2 AND revoked_at IS NULL`,
      ['refund', payment.order_id],
    );
    await ctx.db.query(`UPDATE orders SET status = 'refunded' WHERE id = $1`, [payment.order_id]);
    await audit(ctx.db, {
      actorUserId: null,
      action: 'unlock_revoked',
      targetType: 'order',
      targetId: payment.order_id,
      detail: { reason: 'refund', razorpay_payment_id: entity.id },
    });
    return ok({ ok: true, processed: 'refund.processed' });
  }

  // order.paid and every other event: the payment.captured event does
  // the work. Answer 200 so Razorpay stops retrying.
  return ok({ ok: true, ignored: type ?? 'unknown_event' });
}

export default vercelAdapter(handle);
