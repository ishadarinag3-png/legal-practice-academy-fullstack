// POST /api/admin/entitlements/revoke — revoke a phase unlock manually
// (Phase 3, Worker A). Owner and admin roles. Revoking sets revoked_at /
// revoked_reason on the unlock row ONLY: payment records are never deleted
// or altered (the payment stays on record; only the entitlement changes).
// No active unlock for that user and product is a 404. Audit-logged.

import { vercelAdapter } from '../../_lib/vercel.js';
import { ok, ApiError, checkOrigin, notFound } from '../../_lib/http.js';
import { parseBody, entitlementRevokeSchema } from '../../_lib/validate.js';
import { getProduct } from '../../_lib/payments.js';
import { requireAdmin } from '../../_lib/admin.js';
import { audit } from '../../_lib/audit.js';

export async function handle(ctx, req) {
  if ((req.method || 'GET').toUpperCase() !== 'POST') {
    throw new ApiError(405, 'method_not_allowed', 'Use POST to revoke an unlock.');
  }
  checkOrigin(ctx, req);
  const actor = await requireAdmin(ctx, req, ['owner', 'admin']);
  const { userId, productSlug, reason } = parseBody(entitlementRevokeSchema, req.body);
  const { rows: users } = await ctx.db.query(
    'SELECT id, email, display_name, role, email_verified_at FROM users WHERE id = $1',
    [userId],
  );
  if (users.length === 0) throw notFound('No such user.');
  const product = await getProduct(ctx.db, productSlug);
  if (!product) throw notFound('No such product.');
  const { rowCount } = await ctx.db.query(
    `UPDATE unlocks SET revoked_at = now(), revoked_reason = $1
     WHERE user_id = $2 AND product_id = $3 AND revoked_at IS NULL`,
    [reason ?? null, userId, product.id],
  );
  if (rowCount === 0) {
    throw notFound('This user holds no active unlock for that product.');
  }
  await audit(ctx.db, {
    actorUserId: actor.id,
    action: 'admin.entitlement_revoked',
    targetType: 'user',
    targetId: userId,
    detail: { product: productSlug, reason: reason ?? null },
  });
  return ok({ revoked: true, userId, product: productSlug });
}

export default vercelAdapter(handle);
