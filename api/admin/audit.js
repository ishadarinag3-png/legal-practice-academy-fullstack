// GET /api/admin/audit — list audit-log entries (Phase 3, Worker A).
// Owner and admin roles. Newest first, paginated, filterable by action
// and by actor. The audit log is append-only; nobody edits it through the
// app (ARCHITECTURE.md §6.2). Listing it is not itself audit-logged —
// logging the list would make every view write a row about viewing.
// Rate limit: 100/min per admin user.

import { vercelAdapter } from '../_lib/vercel.js';
import { ok, ApiError } from '../_lib/http.js';
import { parseParams, adminAuditQuerySchema } from '../_lib/validate.js';
import { requireAdmin } from '../_lib/admin.js';

export async function handle(ctx, req) {
  if ((req.method || 'GET').toUpperCase() !== 'GET') {
    throw new ApiError(405, 'method_not_allowed', 'Use GET to list audit entries.');
  }
  await requireAdmin(ctx, req, ['owner', 'admin']);
  const { page, limit, action, actor } = parseParams(adminAuditQuerySchema, req.query || {});
  const offset = (page - 1) * limit;
  const where = [];
  const params = [];
  if (action) { params.push(action); where.push(`action = $${params.length}`); }
  if (actor) { params.push(actor); where.push(`actor_user_id = $${params.length}`); }
  const whereSql = where.length ? ` WHERE ${where.join(' AND ')}` : '';
  const { rows: totalRows } = await ctx.db.query(
    `SELECT count(*)::int AS total FROM audit_log${whereSql}`,
    params,
  );
  const { rows } = await ctx.db.query(
    `SELECT id, actor_user_id, action, target_type, target_id, detail, created_at
     FROM audit_log${whereSql} ORDER BY created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, limit, offset],
  );
  return ok({
    entries: rows.map((r) => ({
      id: r.id,
      actor_user_id: r.actor_user_id,
      action: r.action,
      target_type: r.target_type,
      target_id: r.target_id,
      detail: r.detail,
      created_at: r.created_at,
    })),
    page,
    limit,
    total: totalRows[0].total,
  });
}

export default vercelAdapter(handle);
