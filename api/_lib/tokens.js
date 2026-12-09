// tokens.js — single-use tokens (email verification 24h, password reset 1h,
// owner setup 24h). Only the SHA-256 hash is stored; the raw token is sent
// once (by email, or printed once by the seed script for owner setup) and
// never written to the database or any log.

import { randomToken, sha256Hex } from './passwords.js';

export const TOKEN_EXPIRY = {
  verify: 24 * 60 * 60 * 1000,
  reset: 60 * 60 * 1000,
  setup: 24 * 60 * 60 * 1000,
};

export async function createToken(db, userId, purpose, now = new Date()) {
  const token = randomToken(32);
  const expiresAt = new Date(now.getTime() + TOKEN_EXPIRY[purpose]);
  await db.query(
    `INSERT INTO password_resets (user_id, purpose, token_hash, expires_at)
     VALUES ($1, $2, $3, $4)`,
    [userId, purpose, sha256Hex(token), expiresAt.toISOString()],
  );
  return token;
}

// Returns the token row (with user_id) if it exists, is unused and unexpired.
export async function consumeToken(db, token, purpose, now = new Date()) {
  const { rows } = await db.query(
    `SELECT id, user_id, expires_at, used_at FROM password_resets
     WHERE token_hash = $1 AND purpose = $2`,
    [sha256Hex(token), purpose],
  );
  if (rows.length === 0) return null;
  const row = rows[0];
  if (row.used_at) return null;
  if (new Date(row.expires_at) <= now) return null;
  await db.query('UPDATE password_resets SET used_at = $1 WHERE id = $2', [
    now.toISOString(),
    row.id,
  ]);
  return row;
}

export async function invalidateTokens(db, userId, purpose) {
  await db.query(
    `UPDATE password_resets SET used_at = now()
     WHERE user_id = $1 AND purpose = $2 AND used_at IS NULL`,
    [userId, purpose],
  );
}
