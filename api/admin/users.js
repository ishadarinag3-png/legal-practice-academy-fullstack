// GET /api/admin/users — list/search/paginate users (Phase 3, Worker A).
// Owner and admin roles. Each row carries an entitlements summary (the
// product slugs the user currently holds). Read-only: not audit-logged
// (see api/_lib/admin.js). Rate limit: 100/min per admin user.

import { vercelAdapter } from '../_lib/vercel.js';
import { ok, ApiError } from '../_lib/http.js';
import { parseParams, adminListQuerySchema } from '../_lib/validate.js';
import { listUnlocksForUsers } from '../_lib/auth.js';
import { requireAdmin } from '../_lib/admin.js';

function escapeLike(s) {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

export async function handle(ctx, req) {
  if ((req.method || 'GET').toUpperCase() !== 'GET') {
    throw new ApiError(405, 'method_not_allowed', 'Use GET to list users.');
  }
  await requireAdmin(ctx, req, ['owner', 'admin']);
  const { page, limit, q } = parseParams(adminListQuerySchema, req.query || {});
  const offset = (page - 1) * limit;
  let totalRows;
  let rows;
  if (q) {
    const pattern = `%${escapeLike(q)}%`;
    ({ rows: totalRows } = await ctx.db.query(
      `SELECT count(*)::int AS total FROM users WHERE email ILIKE $1 OR display_name ILIKE $1`,
      [pattern],
    ));
    ({ rows } = await ctx.db.query(
      `SELECT id, email, display_name, role, email_verified_at, created_at
       FROM users WHERE email ILIKE $1 OR display_name ILIKE $1
       ORDER BY created_at DESC LIMIT $2 OFFSET $3`,
      [pattern, limit, offset],
    ));
  } else {
    ({ rows: totalRows } = await ctx.db.query(
      'SELECT count(*)::int AS total FROM users',
    ));
    ({ rows } = await ctx.db.query(
      `SELECT id, email, display_name, role, email_verified_at, created_at
       FROM users ORDER BY created_at DESC LIMIT $1 OFFSET $2`,
      [limit, offset],
    ));
  }
  // One bulk entitlements query for the whole page, not one per user
  // (N-P3-8). The response shape is unchanged.
  const entitlements = await listUnlocksForUsers(ctx.db, rows.map((r) => r.id));
  const users = rows.map((row) => ({
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    role: row.role,
    emailVerified: Boolean(row.email_verified_at),
    createdAt: row.created_at,
    entitlements: entitlements.get(row.id) ?? [],
  }));
  return ok({ users, page, limit, total: totalRows[0].total });
}

export default vercelAdapter(handle);
