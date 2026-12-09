// GET /api/auth/verify-email?token=… — verify an email address.
// Single-use token, 24-hour expiry (ARCHITECTURE.md §7.1). Expired or
// already-used tokens answer 400 with a generic message. A verified email
// is required for checkout (Phase 2), not for progress sync.

import { vercelAdapter } from '../_lib/vercel.js';
import { ok, ApiError } from '../_lib/http.js';
import { parseParams, verifyEmailQuerySchema } from '../_lib/validate.js';
import { consumeToken } from '../_lib/tokens.js';
import { audit } from '../_lib/audit.js';

export async function handle(ctx, req) {
  if ((req.method || 'GET').toUpperCase() !== 'GET') {
    throw new ApiError(405, 'method_not_allowed', 'Use GET for email verification.');
  }
  const { token } = parseParams(verifyEmailQuerySchema, req.query || {});
  const row = await consumeToken(ctx.db, token, 'verify', ctx.now());
  if (!row) {
    throw new ApiError(400, 'invalid_token', 'This verification link is expired or has already been used.');
  }
  await ctx.db.query('UPDATE users SET email_verified_at = now(), updated_at = now() WHERE id = $1', [row.user_id]);
  await audit(ctx.db, { actorUserId: row.user_id, action: 'user.email_verified', targetType: 'user', targetId: row.user_id });
  return ok({ verified: true, message: 'Your email address is verified. You can now sign in.' });
}

export default vercelAdapter(handle);
