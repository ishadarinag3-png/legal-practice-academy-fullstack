// auth.js — server-side sessions (ARCHITECTURE.md §7).
// Opaque random token, SHA-256-hashed in sessions.token_hash, sent as an
// HttpOnly / Secure / SameSite=Lax cookie named lpa_session.
// Sliding expiry: 30 days from last activity. Absolute cap: 90 days from
// creation — after that the user signs in again. Revocation is instant:
// deleting the session row logs the user out immediately.
// Roles are NEVER accepted from the client; they are read from users.role.

import { randomToken, sha256Hex } from './passwords.js';
import { parseCookies, sessionCookieHeader, clearSessionCookieHeader, unauthorized, forbidden } from './http.js';

export const SESSION_COOKIE_NAME = process.env.SESSION_COOKIE_NAME || 'lpa_session';
export const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60; // 30 days
export const SESSION_ABSOLUTE_MAX_SECONDS = 90 * 24 * 60 * 60; // 90 days
const MAX_FAILED_SIGNINS = 5;
const LOCKOUT_MINUTES = 15;
const MAX_FAILED_SIGNINS_PER_IP = 20;

export function hashSessionToken(token) {
  return sha256Hex(token);
}

export async function createSession(db, userId, { userAgent = null, ip = null } = {}) {
  const token = randomToken(32);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + SESSION_MAX_AGE_SECONDS * 1000);
  await db.query(
    `INSERT INTO sessions (user_id, token_hash, expires_at, user_agent, ip)
     VALUES ($1, $2, $3, $4, $5)`,
    [userId, hashSessionToken(token), expiresAt.toISOString(), userAgent, ip],
  );
  return { token, expiresAt };
}

export async function getSessionUser(db, req) {
  const cookies = parseCookies(req.headers?.cookie);
  const token = cookies[SESSION_COOKIE_NAME];
  if (!token) return null;
  const { rows } = await db.query(
    `SELECT s.id AS session_id, s.user_id, s.created_at, s.expires_at,
            u.id AS user_id2, u.email, u.display_name, u.role, u.email_verified_at
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1`,
    [hashSessionToken(token)],
  );
  if (rows.length === 0) return null;
  const row = rows[0];
  const now = new Date();
  if (new Date(row.expires_at) <= now) {
    await db.query('DELETE FROM sessions WHERE id = $1', [row.session_id]);
    return null;
  }
  if (now.getTime() - new Date(row.created_at).getTime() > SESSION_ABSOLUTE_MAX_SECONDS * 1000) {
    await db.query('DELETE FROM sessions WHERE id = $1', [row.session_id]);
    return null;
  }
  // Sliding expiry + last-seen update.
  const newExpiresAt = new Date(now.getTime() + SESSION_MAX_AGE_SECONDS * 1000);
  await db.query(
    'UPDATE sessions SET expires_at = $1, last_seen_at = $2 WHERE id = $3',
    [newExpiresAt.toISOString(), now.toISOString(), row.session_id],
  );
  return {
    id: row.user_id,
    email: row.email,
    displayName: row.display_name,
    role: row.role,
    emailVerifiedAt: row.email_verified_at,
    sessionId: row.session_id,
  };
}

export async function requireAuth(db, req) {
  const user = await getSessionUser(db, req);
  if (!user) throw unauthorized();
  return user;
}

export function requireRole(user, roles) {
  if (!roles.includes(user.role)) {
    throw forbidden('This action needs a higher role.', 'insufficient_role');
  }
  return user;
}

export async function deleteSession(db, req) {
  const cookies = parseCookies(req.headers?.cookie);
  const token = cookies[SESSION_COOKIE_NAME];
  if (token) {
    await db.query('DELETE FROM sessions WHERE token_hash = $1', [hashSessionToken(token)]);
  }
}

export async function deleteAllSessionsForUser(db, userId, exceptSessionId = null) {
  if (exceptSessionId) {
    await db.query('DELETE FROM sessions WHERE user_id = $1 AND id <> $2', [userId, exceptSessionId]);
  } else {
    await db.query('DELETE FROM sessions WHERE user_id = $1', [userId]);
  }
}

export function sessionCookieFor(token, secure) {
  return sessionCookieHeader(token, { maxAgeSeconds: SESSION_MAX_AGE_SECONDS, secure });
}

export function clearSessionCookie(secure) {
  return clearSessionCookieHeader(secure);
}

// --- Brute-force protection (ARCHITECTURE.md §7.1) -------------------------
// Per account: 5 failed sign-ins -> locked for 15 minutes.
// Per IP: 20 failed sign-ins in 15 minutes -> that IP is refused auth
// endpoints for 15 minutes. Counters live in login_attempts (serverless
// functions share no memory). A successful sign-in clears the account's
// failures.

export async function recordLoginAttempt(db, { email, ip, success }) {
  await db.query(
    'INSERT INTO login_attempts (email, ip, success) VALUES ($1, $2, $3)',
    [email.toLowerCase(), ip, success],
  );
}

export async function isAccountLocked(db, email) {
  const { rows } = await db.query(
    `SELECT count(*)::int AS n FROM login_attempts
     WHERE lower(email) = lower($1) AND success = false
       AND attempted_at > now() - ($2 || ' minutes')::interval`,
    [email, String(LOCKOUT_MINUTES)],
  );
  return rows[0].n >= MAX_FAILED_SIGNINS;
}

export async function isIpLocked(db, ip) {
  if (!ip) return false;
  const { rows } = await db.query(
    `SELECT count(*)::int AS n FROM login_attempts
     WHERE ip = $1 AND success = false
       AND attempted_at > now() - ($2 || ' minutes')::interval`,
    [ip, String(LOCKOUT_MINUTES)],
  );
  return rows[0].n >= MAX_FAILED_SIGNINS_PER_IP;
}

export async function clearFailedAttempts(db, email) {
  await db.query('DELETE FROM login_attempts WHERE lower(email) = lower($1) AND success = false', [email]);
}

export async function pruneOldLoginAttempts(db) {
  await db.query(`DELETE FROM login_attempts WHERE attempted_at < now() - interval '1 day'`);
}

// --- Entitlements -----------------------------------------------------------
// The server decides entitlements from the unlocks table. The browser is
// never trusted: no price, role or unlock status is accepted from the client.

export async function hasUnlock(db, userId, productSlug = 'all-phases-2-20') {
  const { rows } = await db.query(
    `SELECT 1 FROM unlocks u JOIN products p ON p.id = u.product_id
     WHERE u.user_id = $1 AND p.slug = $2 AND u.revoked_at IS NULL LIMIT 1`,
    [userId, productSlug],
  );
  return rows.length > 0;
}

export async function listUnlocks(db, userId) {
  const { rows } = await db.query(
    `SELECT p.slug, u.granted_at, u.granted_by
     FROM unlocks u JOIN products p ON p.id = u.product_id
     WHERE u.user_id = $1 AND u.revoked_at IS NULL`,
    [userId],
  );
  return rows.map((r) => r.slug);
}

// One query for many users (the admin users list): returns a Map from
// user id to that user's product slugs, so listing N users costs one
// query instead of N (N-P3-8). Users with no unlocks map to [].
export async function listUnlocksForUsers(db, userIds) {
  const byUser = new Map(userIds.map((id) => [id, []]));
  if (userIds.length === 0) return byUser;
  const { rows } = await db.query(
    `SELECT u.user_id, p.slug
     FROM unlocks u JOIN products p ON p.id = u.product_id
     WHERE u.user_id = ANY($1) AND u.revoked_at IS NULL`,
    [userIds],
  );
  for (const r of rows) byUser.get(r.user_id)?.push(r.slug);
  return byUser;
}
