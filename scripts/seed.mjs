// seed.mjs — seed data that is safe to re-run (idempotent).
// Usage: DATABASE_URL=... [OWNER_EMAIL=...] node scripts/seed.mjs
// Seeds:
//  - products: the one launch product, all-phases-2-20, 99900 paise (₹999).
//    The price is read from this table by the server, never from the browser.
//  - owner account (only when OWNER_EMAIL is set): a user with role 'owner'
//    and NO password, plus a one-time 'setup' token (24h). The token is
//    printed ONCE to stdout for the operator to deliver to the owner
//    securely (e.g. in person or by an encrypted message) — never commit it,
//    never paste it into chat logs. The owner completes setup at
//    POST /api/auth/complete-setup. If the owner already exists, nothing
//    is changed and no new token is printed.
// NO real users, NO secrets, NO real keys are seeded by this script.

import pg from 'pg';
import { getSslConfig } from '../api/_lib/db.js';
import { randomToken, sha256Hex } from '../api/_lib/passwords.js';

const PRODUCT = {
  slug: 'all-phases-2-20',
  name: 'All Phases 2–20 — one-time unlock',
  pricePaise: 99900,
  currency: 'INR',
  description: 'One-time unlock of Phases 2–20 of the Civil Law course (chapters 21–200 as they are written). Phase 1 (chapters 1–20) is free.',
};

export async function seed({ databaseUrl, ownerEmail = process.env.OWNER_EMAIL } = {}) {
  if (!databaseUrl) throw new Error('DATABASE_URL is not set.');
  const client = new pg.Client({ connectionString: databaseUrl, ssl: getSslConfig(databaseUrl) });
  await client.connect();
  try {
    const product = await client.query(
      `INSERT INTO products (slug, name, price_paise, currency, description, active)
       VALUES ($1, $2, $3, $4, $5, true)
       ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name,
         price_paise = EXCLUDED.price_paise, description = EXCLUDED.description
       RETURNING id, slug, price_paise`,
      [PRODUCT.slug, PRODUCT.name, PRODUCT.pricePaise, PRODUCT.currency, PRODUCT.description],
    );
    const out = { product: product.rows[0], owner: null };
    if (ownerEmail) {
      const email = ownerEmail.trim().toLowerCase();
      const existing = await client.query('SELECT id, role FROM users WHERE email = $1', [email]);
      if (existing.rows.length === 0) {
        const { rows } = await client.query(
          `INSERT INTO users (email, password_hash, display_name, role)
           VALUES ($1, NULL, 'Owner', 'owner') RETURNING id, email`,
          [email],
        );
        const token = randomToken(32);
        const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
        await client.query(
          `INSERT INTO password_resets (user_id, purpose, token_hash, expires_at)
           VALUES ($1, 'setup', $2, $3)`,
          [rows[0].id, sha256Hex(token), expiresAt.toISOString()],
        );
        out.owner = { email: rows[0].email, setupToken: token, expiresAt: expiresAt.toISOString() };
      } else {
        out.owner = { email, alreadyExists: true };
      }
    }
    return out;
  } finally {
    await client.end();
  }
}

const isMain = process.argv[1] && process.argv[1].endsWith('seed.mjs');
if (isMain) {
  seed({ databaseUrl: process.env.DATABASE_URL })
    .then((out) => {
      console.log(`product: ${out.product.slug} — ${out.product.price_paise} paise (id ${out.product.id})`);
      if (!out.owner) {
        console.log('owner: skipped (OWNER_EMAIL is not set).');
      } else if (out.owner.alreadyExists) {
        console.log(`owner: ${out.owner.email} already exists — nothing changed.`);
      } else {
        console.log(`owner: created ${out.owner.email} (no password yet).`);
        console.log('ONE-TIME SETUP TOKEN — deliver it to the owner securely, then delete this output:');
        console.log(out.owner.setupToken);
        console.log(`Expires: ${out.owner.expiresAt}`);
      }
    })
    .catch((err) => {
      console.error(err.message);
      process.exit(1);
    });
}
