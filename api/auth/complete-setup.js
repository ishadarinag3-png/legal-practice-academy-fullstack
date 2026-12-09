// POST /api/auth/complete-setup — first-owner setup (ARCHITECTURE.md §7.1).
// The seed script (scripts/seed.mjs) creates the first Owner account from
// OWNER_EMAIL with NO password and a one-time 'setup' token (24h). The owner
// opens the setup link once and sets the password here. The token is
// single-use; the account is marked email-verified at the same time, because
// the owner proved control of the address by receiving the link.
// Only an account with role 'owner' and no password can use this endpoint.

import { vercelAdapter } from '../_lib/vercel.js';
import { ok, checkOrigin, ApiError } from '../_lib/http.js';
import { parseBody, completeSetupSchema } from '../_lib/validate.js';
import { hashPassword } from '../_lib/passwords.js';
import { consumeToken } from '../_lib/tokens.js';
import { audit } from '../_lib/audit.js';

export async function handle(ctx, req) {
  if ((req.method || 'GET').toUpperCase() !== 'POST') {
    throw new ApiError(405, 'method_not_allowed', 'Use POST to complete owner setup.');
  }
  checkOrigin(ctx, req);
  const { token, password, displayName } = parseBody(completeSetupSchema, req.body);
  const row = await consumeToken(ctx.db, token, 'setup', ctx.now());
  if (!row) {
    throw new ApiError(400, 'invalid_token', 'This setup link is expired or has already been used.');
  }
  const { rows } = await ctx.db.query(
    'SELECT id, role, password_hash FROM users WHERE id = $1',
    [row.user_id],
  );
  const user = rows[0];
  if (!user || user.role !== 'owner' || user.password_hash) {
    throw new ApiError(400, 'invalid_token', 'This setup link is expired or has already been used.');
  }
  await ctx.db.query(
    `UPDATE users SET password_hash = $1, display_name = $2,
       email_verified_at = now(), updated_at = now() WHERE id = $3`,
    [hashPassword(password), displayName || 'Owner', user.id],
  );
  await audit(ctx.db, { actorUserId: user.id, action: 'owner.setup_completed', targetType: 'user', targetId: user.id });
  return ok({ setup: true, message: 'Owner account is ready. Please sign in with your new password.' });
}

export default vercelAdapter(handle);
