// POST /api/auth/signin — verify credentials, create a server-side session.
// Wrong password 5 times -> account locked for 15 minutes; 20 failures from
// one IP in 15 minutes -> that IP is refused. Failures always answer with
// the same generic message (never say whether the email or the password was
// wrong). A successful sign-in clears the account's failures.

import { vercelAdapter } from '../_lib/vercel.js';
import { ok, checkOrigin, clientIp, userAgent, ApiError } from '../_lib/http.js';
import { parseBody, signinSchema } from '../_lib/validate.js';
import { verifyPassword } from '../_lib/passwords.js';
import {
  createSession,
  recordLoginAttempt,
  isAccountLocked,
  isIpLocked,
  clearFailedAttempts,
  sessionCookieFor,
  listUnlocks,
} from '../_lib/auth.js';

const GENERIC_FAILURE = 'Email or password is incorrect.';

export async function handle(ctx, req) {
  if ((req.method || 'GET').toUpperCase() !== 'POST') {
    throw new ApiError(405, 'method_not_allowed', 'Use POST for sign-in.');
  }
  checkOrigin(ctx, req);
  const { email, password } = parseBody(signinSchema, req.body);
  const ip = clientIp(req);

  if (await isIpLocked(ctx.db, ip)) {
    throw new ApiError(423, 'locked', 'Too many failed sign-ins from this address. Try again in 15 minutes.');
  }
  if (await isAccountLocked(ctx.db, email)) {
    throw new ApiError(423, 'locked', 'This account is locked after too many failed sign-ins. Try again in 15 minutes.');
  }

  const { rows } = await ctx.db.query(
    'SELECT id, email, password_hash, display_name, role, email_verified_at FROM users WHERE email = $1',
    [email],
  );
  const user = rows[0];
  const passwordOk = user && user.password_hash ? verifyPassword(password, user.password_hash) : false;

  if (!passwordOk) {
    await recordLoginAttempt(ctx.db, { email, ip, success: false });
    throw new ApiError(401, 'invalid_credentials', GENERIC_FAILURE);
  }

  await recordLoginAttempt(ctx.db, { email, ip, success: true });
  await clearFailedAttempts(ctx.db, email);
  await ctx.db.query('UPDATE users SET last_sign_in_at = now() WHERE id = $1', [user.id]);

  const { token } = await createSession(ctx.db, user.id, { userAgent: userAgent(req), ip });
  const unlocked = await listUnlocks(ctx.db, user.id);

  return ok(
    {
      user: {
        id: user.id,
        email: user.email,
        displayName: user.display_name,
        role: user.role,
        emailVerified: Boolean(user.email_verified_at),
      },
      unlocked,
    },
    200,
    { 'set-cookie': sessionCookieFor(token, ctx.config.sessionCookieSecure) },
  );
}

export default vercelAdapter(handle);
