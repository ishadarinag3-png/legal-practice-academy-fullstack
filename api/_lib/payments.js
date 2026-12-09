// payments.js — payment recording: the one place where a payment becomes
// an unlock. Used by BOTH POST /api/payments/verify and POST
// /api/payments/webhook, so a buyer is unlocked whichever path lands first,
// and a replay of either path changes nothing the second time.
//
// Rules (ARCHITECTURE.md §8.2 steps 6–7):
//   - payment row + unlock row are written INSIDE ONE transaction, so a
//     payment can never be recorded without its unlock, or vice versa.
//   - idempotency is enforced by the database, not by memory:
//     payments.razorpay_payment_id is unique, and the unlock insert uses
//     the partial unique index on (user_id, product_id) WHERE
//     revoked_at IS NULL. A repeat insert is a no-op (ON CONFLICT DO
//     NOTHING), never a second row.
//   - every real grant is written to audit_log.
// Merged-tree change (review §2 C-5e): the transaction runs on Phase 1's
// db.transaction() (ctx.db), not on a raw pg Pool client — the Phase 2
// pool.connect() shape does not exist in the merged tree.

import { PRODUCT_SLUG } from './entitlements.js';
import { audit } from './audit.js';

export { PRODUCT_SLUG };

export async function getProduct(db, slug = PRODUCT_SLUG) {
  const { rows } = await db.query(
    `SELECT id, slug, name, price_paise, currency, description, active
       FROM products WHERE slug = $1`,
    [slug],
  );
  return rows[0] ?? null;
}

export async function findOrderByRazorpayId(db, razorpayOrderId) {
  const { rows } = await db.query(
    `SELECT id, user_id, product_id, razorpay_order_id, amount_paise, currency, status
     FROM orders WHERE razorpay_order_id = $1`,
    [razorpayOrderId],
  );
  return rows[0] ?? null;
}

export async function findPaymentByRazorpayId(db, razorpayPaymentId) {
  const { rows } = await db.query(
    `SELECT id, order_id, razorpay_payment_id, amount_paise, method, status
     FROM payments WHERE razorpay_payment_id = $1`,
    [razorpayPaymentId],
  );
  return rows[0] ?? null;
}

// Record a captured payment and grant the unlock, atomically.
// `payment` is { razorpay_payment_id, amount_paise, method, raw_payload }.
// Returns { paymentCreated, unlockCreated }.
export async function recordPaymentAndUnlock(db, { userId, productId, order, payment }) {
  return db.transaction(async (tx) => {
    const payRes = await tx.query(
      `INSERT INTO payments (order_id, razorpay_payment_id, amount_paise, method, status, raw_payload)
       VALUES ($1, $2, $3, $4, 'captured', $5)
       ON CONFLICT (razorpay_payment_id) DO NOTHING
       RETURNING id`,
      [order.id, payment.razorpay_payment_id, payment.amount_paise, payment.method ?? null, JSON.stringify(payment.raw_payload ?? payment)],
    );
    const paymentCreated = payRes.rowCount > 0;
    await tx.query(
      `UPDATE orders SET status = 'paid', paid_at = now() WHERE id = $1 AND status <> 'paid'`,
      [order.id],
    );
    const unlockRes = await tx.query(
      `INSERT INTO unlocks (user_id, product_id, order_id, granted_by)
       VALUES ($1, $2, $3, 'payment')
       ON CONFLICT (user_id, product_id) WHERE revoked_at IS NULL DO NOTHING
       RETURNING id`,
      [userId, productId, order.id],
    );
    const unlockCreated = unlockRes.rowCount > 0;
    if (paymentCreated || unlockCreated) {
      await audit(tx, {
        actorUserId: userId,
        action: 'unlock_granted',
        targetType: 'order',
        targetId: order.id,
        detail: {
          product: PRODUCT_SLUG,
          razorpay_order_id: order.razorpay_order_id,
          razorpay_payment_id: payment.razorpay_payment_id,
          amount_paise: payment.amount_paise,
        },
      });
    }
    return { paymentCreated, unlockCreated };
  });
}
