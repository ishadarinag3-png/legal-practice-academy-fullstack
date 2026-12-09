// POST /api/auth/reset-password — set a new password with a reset token.
// Token is single-use, 1-hour expiry. After a reset, ALL sessions for the
// user are deleted, so only the person who reset the password stays signed
// in (they must sign in again with the new password).

import { vercelAdapter } from '../_lib/vercel.js';
import { ok, checkOrigin, ApiError } from '../_lib/http.js';
import { parseBody, resetPasswordSchema } from '../_lib/validate.js';
import { hashPassword } from '../_lib/passwords.js';
import { consumeToken } from '../_lib/tokens.js';
import { deleteAllSessionsForUser } from '../_lib/auth.js';
import { audit } from '../_lib/audit.js';

export async function handle(ctx, req) {
  if ((req.method || 'GET').toUpperCase() !== 'POST') {
    throw new ApiError(405, 'method_not_allowed', 'Use POST to reset a password.');
  }
  checkOrigin(ctx, req);
  const { token, password } = parseBody(resetPasswordSchema, req.body);
  const row = await consumeToken(ctx.db, token, 'reset', ctx.now());
  if (!row) {
    throw new ApiError(400, 'invalid_token', 'This reset link is expired or has already been used.');
  }
  await ctx.db.transaction(async (tx) => {
    await tx.query('UPDATE users SET password_hash = $1, updated_at = now() WHERE id = $2', [
      hashPassword(password),
      row.user_id,
    ]);
    await deleteAllSessionsForUser(tx, row.user_id);
  });
  await audit(ctx.db, { actorUserId: row.user_id, action: 'user.password_reset', targetType: 'user', targetId: row.user_id });
  return ok({ reset: true, message: 'Your password has been changed. Please sign in with your new password.' });
}

export default vercelAdapter(handle);
