// GET /api/auth/me — return the signed-in user and their entitlements.
// 401 when there is no valid session. Used by assets/api.js getMe().

import { vercelAdapter } from '../_lib/vercel.js';
import { ok, ApiError } from '../_lib/http.js';
import { requireAuth, listUnlocks } from '../_lib/auth.js';

export async function handle(ctx, req) {
  if ((req.method || 'GET').toUpperCase() !== 'GET') {
    throw new ApiError(405, 'method_not_allowed', 'Use GET for /api/auth/me.');
  }
  const user = await requireAuth(ctx.db, req);
  const unlocked = await listUnlocks(ctx.db, user.id);
  return ok({
    user: {
      id: user.id,
      email: user.email,
      displayName: user.displayName,
      role: user.role,
      emailVerified: Boolean(user.emailVerifiedAt),
    },
    unlocked,
  });
}

export default vercelAdapter(handle);
