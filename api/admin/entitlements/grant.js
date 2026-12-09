// POST /api/admin/entitlements/grant — grant a phase unlock manually
// (Phase 3, Worker A). Owner and admin roles. The manual fallback for
// exceptional cases (ARCHITECTURE.md §8.5): a buyer who paid outside
// Razorpay, or a goodwill unlock. The unlock is recorded with
// granted_by 'admin' and is audit-logged. An already-unlocked user gets
// 409 already_unlocked. The product defaults to all-phases-2-20.

import { vercelAdapter } from '../../_lib/vercel.js';
import { ok, ApiError, checkOrigin, notFound } from '../../_lib/http.js';
import { parseBody, entitlementGrantSchema } from '../../_lib/validate.js';
import { hasUnlock } from '../../_lib/auth.js';
import { getProduct } from '../../_lib/payments.js';
import { requireAdmin } from '../../_lib/admin.js';
import { audit } from '../../_lib/audit.js';

export async function handle(ctx, req) {
  if ((req.method || 'GET').toUpperCase() !== 'POST') {
    throw new ApiError(405, 'method_not_allowed', 'Use POST to grant an unlock.');
  }
  checkOrigin(ctx, req);
  const actor = await requireAdmin(ctx, req, ['owner', 'admin']);
  const { userId, productSlug, reason } = parseBody(entitlementGrantSchema, req.body);
  const { rows: users } = await ctx.db.query(
    'SELECT id, email, display_name, role, email_verified_at FROM users WHERE id = $1',
    [userId],
  );
  if (users.length === 0) throw notFound('No such user.');
  const product = await getProduct(ctx.db, productSlug);
  if (!product) throw notFound('No such product.');
  if (await hasUnlock(ctx.db, userId, productSlug)) {
    throw new ApiError(409, 'already_unlocked', 'This user already holds that unlock.');
  }
  const { rowCount } = await ctx.db.query(
    `INSERT INTO unlocks (user_id, product_id, granted_by)
     VALUES ($1, $2, 'admin')
     ON CONFLICT (user_id, product_id) WHERE revoked_at IS NULL DO NOTHING
     RETURNING id`,
    [userId, product.id],
  );
  if (rowCount === 0) {
    // Lost a race with a concurrent grant: the unlock exists now.
    throw new ApiError(409, 'already_unlocked', 'This user already holds that unlock.');
  }
  await audit(ctx.db, {
    actorUserId: actor.id,
    action: 'admin.entitlement_granted',
    targetType: 'user',
    targetId: userId,
    detail: { product: productSlug, reason: reason ?? null },
  });
  return ok({ granted: true, userId, product: productSlug });
}

export default vercelAdapter(handle);
