// rate-limit.js — DB-backed rate limiting (ARCHITECTURE.md §7.1, §9.5).
// Auth endpoints: lockout rules in auth.js (login_attempts).
// Other authenticated endpoints: 100 requests/minute per user.
// Public content endpoint: 60 requests/minute per IP.
// Over the limit -> 429 with Retry-After. Counters live in rate_limits;
// serverless functions share no memory, so in-memory counters would not work.

import { ApiError } from './http.js';

export const AUTHENTICATED_PER_MINUTE = 100;
export const PUBLIC_CONTENT_PER_MINUTE = 60;
// Payment endpoints (B2 — these were unwired in Phase 2). Order creation is
// the expensive one (a Razorpay order per request), so its per-IP limit is
// tight; verify is cheap to check but signature-guessable, so it is capped
// per IP as well. The webhook is exempt by design: it is server-to-server
// from Razorpay, and idempotency (unique payment id) is its protection.
export const CREATE_ORDER_PER_IP_PER_MINUTE = 10;
export const VERIFY_PER_IP_PER_MINUTE = 60;
const WINDOW_SECONDS = 60;

function windowStart(now) {
  const d = new Date(now);
  d.setMilliseconds(0);
  d.setSeconds(0);
  return d;
}

// Atomic increment-or-insert. Returns { allowed, retryAfterSeconds }.
export async function checkRateLimit(db, key, limit) {
  const now = new Date();
  const start = windowStart(now);
  const { rows } = await db.query(
    `INSERT INTO rate_limits (key, window_start, count)
     VALUES ($1, $2, 1)
     ON CONFLICT (key, window_start)
     DO UPDATE SET count = rate_limits.count + 1
     RETURNING count`,
    [key, start.toISOString()],
  );
  const count = rows[0].count;
  if (count > limit) {
    const retryAfter = WINDOW_SECONDS - now.getSeconds();
    const err = new ApiError(429, 'rate_limited', 'Too many requests. Please try again shortly.');
    err.retryAfter = Math.max(1, retryAfter);
    throw err;
  }
  return { allowed: true };
}

export async function checkUserRateLimit(db, userId) {
  return checkRateLimit(db, `user:${userId}:api`, AUTHENTICATED_PER_MINUTE);
}

export async function checkPublicContentRateLimit(db, ip) {
  return checkRateLimit(db, `ip:${ip || 'unknown'}:content`, PUBLIC_CONTENT_PER_MINUTE);
}

export async function checkCreateOrderRateLimit(db, ip) {
  return checkRateLimit(db, `ip:${ip || 'unknown'}:create-order`, CREATE_ORDER_PER_IP_PER_MINUTE);
}

export async function checkVerifyRateLimit(db, ip) {
  return checkRateLimit(db, `ip:${ip || 'unknown'}:verify`, VERIFY_PER_IP_PER_MINUTE);
}

export async function pruneOldRateLimits(db) {
  await db.query(`DELETE FROM rate_limits WHERE window_start < now() - interval '1 day'`);
}
