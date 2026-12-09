// GET /api/admin/payments — list payments (Phase 3, Worker A).
// Owner and admin roles. Newest first, with the buyer's email and the
// Razorpay order/payment references. Read-only: the admin GUI shows payment
// status; it does not move money (refunds stay manual, from the Razorpay
// dashboard — ARCHITECTURE.md §8.4). Not audit-logged (see api/_lib/admin.js).
// Rate limit: 100/min per admin user.

import { vercelAdapter } from '../_lib/vercel.js';
import { ok, ApiError } from '../_lib/http.js';
import { parseParams, adminPaymentsQuerySchema } from '../_lib/validate.js';
import { requireAdmin } from '../_lib/admin.js';

export async function handle(ctx, req) {
  if ((req.method || 'GET').toUpperCase() !== 'GET') {
    throw new ApiError(405, 'method_not_allowed', 'Use GET to list payments.');
  }
  await requireAdmin(ctx, req, ['owner', 'admin']);
  const { page, limit, status } = parseParams(adminPaymentsQuerySchema, req.query || {});
  const offset = (page - 1) * limit;
  let totalRows;
  let rows;
  if (status) {
    ({ rows: totalRows } = await ctx.db.query(
      'SELECT count(*)::int AS total FROM payments p WHERE p.status = $1',
      [status],
    ));
    ({ rows } = await ctx.db.query(
      `SELECT p.id, p.razorpay_payment_id, p.amount_paise, p.method, p.status, p.created_at,
              o.user_id, o.razorpay_order_id, u.email
       FROM payments p JOIN orders o ON o.id = p.order_id JOIN users u ON u.id = o.user_id
       WHERE p.status = $1 ORDER BY p.created_at DESC LIMIT $2 OFFSET $3`,
      [status, limit, offset],
    ));
  } else {
    ({ rows: totalRows } = await ctx.db.query(
      'SELECT count(*)::int AS total FROM payments',
    ));
    ({ rows } = await ctx.db.query(
      `SELECT p.id, p.razorpay_payment_id, p.amount_paise, p.method, p.status, p.created_at,
              o.user_id, o.razorpay_order_id, u.email
       FROM payments p JOIN orders o ON o.id = p.order_id JOIN users u ON u.id = o.user_id
       ORDER BY p.created_at DESC LIMIT $1 OFFSET $2`,
      [limit, offset],
    ));
  }
  return ok({
    payments: rows.map((p) => ({
      id: p.id,
      user_id: p.user_id,
      email: p.email,
      razorpay_order_id: p.razorpay_order_id,
      razorpay_payment_id: p.razorpay_payment_id,
      amount_paise: p.amount_paise,
      method: p.method,
      status: p.status,
      created_at: p.created_at,
    })),
    page,
    limit,
    total: totalRows[0].total,
  });
}

export default vercelAdapter(handle);
