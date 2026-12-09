// GET /api/admin/users/:id — one user's detail (Phase 3, Worker A).
// Owner and admin roles. Returns the user, their active entitlements,
// their payments (newest first) and a progress summary. Read-only: not
// audit-logged (see api/_lib/admin.js). Rate limit: 100/min per admin user.
// Vercel routing: api/admin/users/[id].js, as api/content/chapter/[n].js.

import { vercelAdapter } from '../../_lib/vercel.js';
import { ok, ApiError, notFound } from '../../_lib/http.js';
import { parseParams, adminUserIdParamSchema } from '../../_lib/validate.js';
import { requireAdmin } from '../../_lib/admin.js';

export async function handle(ctx, req) {
  if ((req.method || 'GET').toUpperCase() !== 'GET') {
    throw new ApiError(405, 'method_not_allowed', 'Use GET for a user.');
  }
  await requireAdmin(ctx, req, ['owner', 'admin']);
  const { id } = parseParams(adminUserIdParamSchema, {
    id: String(req.params?.id ?? req.query?.id ?? ''),
  });
  const { rows } = await ctx.db.query(
    `SELECT id, email, display_name, role, email_verified_at, created_at, last_sign_in_at
     FROM users WHERE id = $1`,
    [id],
  );
  const row = rows[0];
  if (!row) throw notFound('No such user.');
  // listUnlocks() returns slugs only; the detail view also needs
  // granted_at / granted_by, so it queries the join directly.
  const { rows: unlockRows } = await ctx.db.query(
    `SELECT p.slug, u.granted_at, u.granted_by
     FROM unlocks u JOIN products p ON p.id = u.product_id
     WHERE u.user_id = $1 AND u.revoked_at IS NULL`,
    [id],
  );
  const { rows: paymentRows } = await ctx.db.query(
    `SELECT p.id, p.razorpay_payment_id, p.amount_paise, p.method, p.status, p.created_at,
            o.id AS order_id, o.razorpay_order_id
     FROM payments p JOIN orders o ON o.id = p.order_id
     WHERE o.user_id = $1 ORDER BY p.created_at DESC LIMIT $2 OFFSET $3`,
    [id, 50, 0],
  );
  const { rows: progressRows } = await ctx.db.query(
    'SELECT chapter_no FROM progress WHERE user_id = $1 AND completed = true ORDER BY chapter_no ASC',
    [id],
  );
  return ok({
    user: {
      id: row.id,
      email: row.email,
      displayName: row.display_name,
      role: row.role,
      emailVerified: Boolean(row.email_verified_at),
      createdAt: row.created_at,
      lastSignInAt: row.last_sign_in_at ?? null,
    },
    entitlements: unlockRows.map((u) => ({ slug: u.slug, grantedAt: u.granted_at, grantedBy: u.granted_by })),
    payments: paymentRows.map((p) => ({
      id: p.id,
      razorpay_payment_id: p.razorpay_payment_id,
      amount_paise: p.amount_paise,
      method: p.method,
      status: p.status,
      created_at: p.created_at,
      order_id: p.order_id,
      razorpay_order_id: p.razorpay_order_id,
    })),
    progress: {
      completedChapters: progressRows.map((r) => Number(r.chapter_no)),
      completedCount: progressRows.length,
    },
  });
}

export default vercelAdapter(handle);
