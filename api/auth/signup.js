// POST /api/auth/signup — create a user and send a verification email.
// ARCHITECTURE.md §7.1: minimum 8-character password; duplicate email ->
// 409 with a generic message; the account works immediately for progress
// sync, checkout stays blocked until the email is verified (Phase 2).
// Role is always 'user' — it is never accepted from the client.

import { vercelAdapter } from '../_lib/vercel.js';
import { ok, checkOrigin } from '../_lib/http.js';
import { parseBody, signupSchema } from '../_lib/validate.js';
import { hashPassword } from '../_lib/passwords.js';
import { createToken } from '../_lib/tokens.js';
import { verificationEmail } from '../_lib/email.js';
import { ApiError } from '../_lib/http.js';
import { checkRateLimit } from '../_lib/rate-limit.js';
import { clientIp } from '../_lib/http.js';
import { audit } from '../_lib/audit.js';

export async function handle(ctx, req) {
  if ((req.method || 'GET').toUpperCase() !== 'POST') {
    throw new ApiError(405, 'method_not_allowed', 'Use POST for sign-up.');
  }
  checkOrigin(ctx, req);
  await checkRateLimit(ctx.db, `ip:${clientIp(req) || 'unknown'}:signup`, 10);
  const { email, password, displayName } = parseBody(signupSchema, req.body);

  const existing = await ctx.db.query('SELECT id FROM users WHERE email = $1', [email]);
  if (existing.rows.length > 0) {
    throw new ApiError(409, 'email_exists', 'An account with this email already exists. Try signing in.');
  }

  const user = await ctx.db.transaction(async (tx) => {
    const { rows } = await tx.query(
      `INSERT INTO users (email, password_hash, display_name, role)
       VALUES ($1, $2, $3, 'user')
       RETURNING id, email, display_name, role, email_verified_at, created_at`,
      [email, hashPassword(password), displayName || ''],
    );
    return rows[0];
  });

  const token = await createToken(ctx.db, user.id, 'verify', ctx.now());
  let emailSent = false;
  try {
    const result = await ctx.mailer.send({
      to: email,
      ...verificationEmail({ appUrl: ctx.config.appUrl, token, displayName: user.display_name }),
    });
    emailSent = result.sent === true;
  } catch (err) {
    // Email failure must not leak whether the account was created, and must
    // not fail sign-up: the user can request a new verification email later.
    // (Resend is configured in production; this path is for misconfiguration.)
    console.error('verification email failed', err.message);
  }
  await audit(ctx.db, { actorUserId: user.id, action: 'user.signup', targetType: 'user', targetId: user.id, detail: { emailSent } });

  return ok(
    {
      user: {
        id: user.id,
        email: user.email,
        displayName: user.display_name,
        role: user.role,
        emailVerified: Boolean(user.email_verified_at),
      },
      emailSent,
      message: emailSent
        ? 'Account created. Please check your email to verify your address.'
        : 'Account created. Email verification is not configured yet — ask the site owner to set up email sending.',
    },
    201,
  );
}

export default vercelAdapter(handle);
