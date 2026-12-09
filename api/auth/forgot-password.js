// POST /api/auth/forgot-password — request a password-reset email.
// Always answers "if an account exists, a reset link has been sent" — it
// never reveals whether the email is registered. The token is 32 random
// bytes, SHA-256-hashed in password_resets, 1-hour expiry, single-use.
// After a reset, all sessions for that user are deleted (reset-password.js).

import { vercelAdapter } from '../_lib/vercel.js';
import { ok, checkOrigin, clientIp, ApiError } from '../_lib/http.js';
import { parseBody, forgotPasswordSchema } from '../_lib/validate.js';
import { createToken, invalidateTokens } from '../_lib/tokens.js';
import { passwordResetEmail } from '../_lib/email.js';
import { checkRateLimit } from '../_lib/rate-limit.js';

export async function handle(ctx, req) {
  if ((req.method || 'GET').toUpperCase() !== 'POST') {
    throw new ApiError(405, 'method_not_allowed', 'Use POST to request a password reset.');
  }
  checkOrigin(ctx, req);
  await checkRateLimit(ctx.db, `ip:${clientIp(req) || 'unknown'}:forgot-password`, 10);
  const { email } = parseBody(forgotPasswordSchema, req.body);

  const { rows } = await ctx.db.query('SELECT id FROM users WHERE email = $1', [email]);
  if (rows.length > 0) {
    const userId = rows[0].id;
    await invalidateTokens(ctx.db, userId, 'reset');
    const token = await createToken(ctx.db, userId, 'reset', ctx.now());
    try {
      await ctx.mailer.send({
        to: email,
        ...passwordResetEmail({ appUrl: ctx.config.appUrl, token }),
      });
    } catch (err) {
      console.error('password-reset email failed', err.message);
    }
  }
  // Same answer whether or not the account exists.
  return ok({ message: 'If an account exists for that email, a password-reset link has been sent.' });
}

export default vercelAdapter(handle);
