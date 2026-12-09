// POST /api/auth/signout — delete the session row and clear the cookie.
// "Sign out everywhere" is a separate Phase 3 account action; the endpoint
// accepts { everywhere: true } and deletes all sessions for the user.

import { vercelAdapter } from '../_lib/vercel.js';
import { ok, checkOrigin, ApiError } from '../_lib/http.js';
import { deleteSession, deleteAllSessionsForUser, getSessionUser, clearSessionCookie } from '../_lib/auth.js';

export async function handle(ctx, req) {
  if ((req.method || 'GET').toUpperCase() !== 'POST') {
    throw new ApiError(405, 'method_not_allowed', 'Use POST for sign-out.');
  }
  checkOrigin(ctx, req);
  const everywhere = req.body && req.body.everywhere === true;
  if (everywhere) {
    const user = await getSessionUser(ctx.db, req);
    if (user) await deleteAllSessionsForUser(ctx.db, user.id);
  } else {
    await deleteSession(ctx.db, req);
  }
  return ok(
    { signedOut: true },
    200,
    { 'set-cookie': clearSessionCookie(ctx.config.sessionCookieSecure) },
  );
}

export default vercelAdapter(handle);
