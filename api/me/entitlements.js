// GET /api/me/entitlements — the signed-in user's unlocks.
// The server decides entitlements from the unlocks table; the browser is
// never trusted with unlock status (ARCHITECTURE.md §9.2).

import { vercelAdapter } from '../_lib/vercel.js';
import { ok, ApiError } from '../_lib/http.js';
import { requireAuth, listUnlocks } from '../_lib/auth.js';
import { checkUserRateLimit } from '../_lib/rate-limit.js';

export async function handle(ctx, req) {
  if ((req.method || 'GET').toUpperCase() !== 'GET') {
    throw new ApiError(405, 'method_not_allowed', 'Use GET for entitlements.');
  }
  const user = await requireAuth(ctx.db, req);
  await checkUserRateLimit(ctx.db, user.id);
  const unlocked = await listUnlocks(ctx.db, user.id);
  return ok({ unlocked, emailVerified: Boolean(user.emailVerifiedAt) });
}

export default vercelAdapter(handle);
