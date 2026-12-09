// admin.js — shared gate for the /api/admin/* endpoints (Phase 3, Worker A).
// Every admin endpoint: authenticated session, role from the DATABASE (never
// from the client), then the per-user rate limit (100/min, the same as the
// other authenticated endpoints). 401 unauthenticated, 403 insufficient
// role — the same codes the rest of the API uses (see api/_lib/http.js).
// Reads are NOT audit-logged (a list view is not an action, and logging the
// audit list would make it log itself); every state-changing admin action
// calls audit() in its own handler.

import { requireAuth, requireRole } from './auth.js';
import { checkUserRateLimit } from './rate-limit.js';

export async function requireAdmin(ctx, req, roles = ['owner', 'admin']) {
  const user = await requireAuth(ctx.db, req);
  requireRole(user, roles);
  await checkUserRateLimit(ctx.db, user.id);
  return user;
}
