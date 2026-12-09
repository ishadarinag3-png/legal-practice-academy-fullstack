// POST /api/admin/users/:id/role — change a user's role (Phase 3, Worker A).
// Owner only. Two guards, in this order:
//   1. Last owner: demoting the only owner in the table is refused (403
//      last_owner) — losing the last owner would leave nobody able to
//      manage owners. Checked first because it is the more serious failure.
//   2. Own role: nobody changes their own role (403 cannot_change_own_role).
// The role comes from the body and must be user/admin/owner; anything else
// (including a client-supplied trust flag) is a 400 validation_error.
// Every change is audit-logged (admin.role_changed).
//
// The last-owner check and the UPDATE run inside ONE transaction that
// locks the owner rows (SELECT ... FOR UPDATE), so two owners demoting
// each other concurrently cannot both pass the count check: the second
// transaction waits for the first to commit, then re-reads the count
// (now 1) and is refused. Without the lock both would read 2 owners and
// both demotions would land, leaving zero owners (B-P3-2).
// Note: FOR UPDATE cannot be combined with an aggregate, so the lock
// query selects the owner ids and the count is the row count.
// A no-op change (role already equals the target's current role) returns
// the user unchanged with no UPDATE and no audit row (N-P3-4).

import { vercelAdapter } from '../../../_lib/vercel.js';
import { ok, ApiError, checkOrigin, notFound, forbidden } from '../../../_lib/http.js';
import { parseBody, parseParams, adminRoleChangeSchema, adminUserIdParamSchema } from '../../../_lib/validate.js';
import { requireAdmin } from '../../../_lib/admin.js';
import { audit } from '../../../_lib/audit.js';

export async function handle(ctx, req) {
  if ((req.method || 'GET').toUpperCase() !== 'POST') {
    throw new ApiError(405, 'method_not_allowed', 'Use POST to change a role.');
  }
  checkOrigin(ctx, req);
  const actor = await requireAdmin(ctx, req, ['owner']);
  const { id } = parseParams(adminUserIdParamSchema, {
    id: String(req.params?.id ?? req.query?.id ?? ''),
  });
  const { role } = parseBody(adminRoleChangeSchema, req.body);
  const user = await ctx.db.transaction(async (tx) => {
    const { rows } = await tx.query('SELECT id, email, display_name, role, email_verified_at, created_at FROM users WHERE id = $1', [id]);
    const target = rows[0];
    if (!target) throw notFound('No such user.');
    if (target.role === 'owner' && role !== 'owner') {
      // Lock the owner rows first: a concurrent demotion waits here until
      // this transaction commits, then re-reads the count.
      const { rows: owners } = await tx.query(
        "SELECT id FROM users WHERE role = 'owner' FOR UPDATE",
      );
      if (owners.length <= 1) {
        throw forbidden('Refusing to demote the last owner.', 'last_owner');
      }
    }
    if (target.id === actor.id) {
      throw forbidden('You cannot change your own role.', 'cannot_change_own_role');
    }
    if (target.role === role) return target;
    // Capture the old role BEFORE the update: some db layers return the
    // same row object the update then mutates, which would make the audit
    // record from === to (see products.js for the same pattern).
    const fromRole = target.role;
    const { rows: updated } = await tx.query(
      `UPDATE users SET role = $1, updated_at = now() WHERE id = $2
       RETURNING id, email, display_name, role, email_verified_at, created_at`,
      [role, id],
    );
    const changed = updated[0];
    await audit(tx, {
      actorUserId: actor.id,
      action: 'admin.role_changed',
      targetType: 'user',
      targetId: id,
      detail: { from: fromRole, to: role },
    });
    return changed;
  });
  return ok({
    user: {
      id: user.id,
      email: user.email,
      displayName: user.display_name,
      role: user.role,
      emailVerified: Boolean(user.email_verified_at),
      createdAt: user.created_at,
    },
  });
}

export default vercelAdapter(handle);
