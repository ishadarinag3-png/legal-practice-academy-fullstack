// live-compare.mjs — DEV-ONLY verification tool (never deployed:
// .vercelignore excludes scripts/). Run scripts/compare-content.mjs against a
// REAL local server (the real chapter handler + real Postgres) so the
// "locked = 403 with zero lesson bytes / unlocked = 200 byte-identical"
// proof runs even though no deployment exists.
// Usage (DATABASE_URL must point at a disposable test database):
//   DATABASE_URL='postgres://<user>:<password>@localhost:5432/<db>?sslmode=disable' \
//     node scripts/live-compare.mjs
// It migrates, seeds, imports, creates one verified user, grants that user
// the all-phases-2-20 unlock directly in the DB (test-only setup, the
// same grant the payment webhook would write — granted_by 'admin', the
// manual-grant path the admin GUI uses), signs in, serves the real
// chapter handler on 127.0.0.1, and calls compareContent() with the
// session cookie held in memory only (never printed, never written).

import pg from 'pg';
import http from 'node:http';
import { migrate } from '../scripts/migrate.mjs';
import { seed } from '../scripts/seed.mjs';
import { importContent } from '../scripts/import-content.mjs';
import { compareContent } from '../scripts/compare-content.mjs';
import { testCtx } from '../api/_lib/vercel.js';
import { dbFromPool, getSslConfig } from '../api/_lib/db.js';
import { call } from '../test/helpers/flow.mjs';
import { handle as signup } from '../api/auth/signup.js';
import { handle as signin } from '../api/auth/signin.js';
import { handle as verifyEmail } from '../api/auth/verify-email.js';
import chapterDefault from '../api/content/chapter/[n].js';

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) throw new Error('DATABASE_URL is not set.');

const pool = new pg.Pool({ connectionString: DATABASE_URL, max: 2, ssl: getSslConfig(DATABASE_URL) });
const db = dbFromPool(pool);

const mig = await migrate({ databaseUrl: DATABASE_URL });
console.log('migrations:', JSON.stringify(mig.map((r) => `${r.file}:${r.status}`)));
const seeded = await seed({ databaseUrl: DATABASE_URL });
console.log('seed product:', seeded.product.slug, seeded.product.price_paise);
const imported = await importContent({ databaseUrl: DATABASE_URL });
console.log(`import: ${imported.written} rows, ${imported.totalSections} sections, ${imported.totalMcqs} MCQs`);

// One verified, unlocked buyer (test-only setup).
const { ctx, sent } = testCtx({ db });
const s = await call(signup, ctx, { method: 'POST', headers: {}, query: {}, body: { email: 'buyer@example.in', password: 'integration test phrase', displayName: 'Buyer' } });
if (s.status !== 201) throw new Error(`signup failed: ${JSON.stringify(s.body)}`);
const mail = sent.find((m) => m.text && m.text.includes('verify-email'));
const token = mail.text.match(/token=([0-9a-f]+)/)[1];
const v = await call(verifyEmail, ctx, { method: 'GET', headers: {}, query: { token }, body: undefined });
if (v.status !== 200) throw new Error(`verify failed: ${JSON.stringify(v.body)}`);
const login = await call(signin, ctx, { method: 'POST', headers: {}, query: {}, body: { email: 'buyer@example.in', password: 'integration test phrase' } });
if (login.status !== 200) throw new Error(`signin failed: ${JSON.stringify(login.body)}`);
const cookie = login.headers['set-cookie'].split(';')[0]; // 'lpa_session=<token>' — kept in memory only
const userRow = (await db.query('SELECT id FROM users WHERE email = $1', ['buyer@example.in'])).rows[0];
const productRow = (await db.query('SELECT id FROM products WHERE slug = $1', ['all-phases-2-20'])).rows[0];
await db.query(
  "INSERT INTO unlocks (user_id, product_id, granted_by) VALUES ($1, $2, 'admin') ON CONFLICT DO NOTHING",
  [userRow.id, productRow.id],
);
console.log('test buyer verified + unlocked (grant written directly as admin, test-only)');

// Minimal HTTP server around the real Vercel-adapted chapter handler.
const server = http.createServer((req, res) => {
  const m = req.url.match(/^\/api\/content\/chapter\/(\d+)/);
  if (!m) { res.writeHead(404, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: 'not_found' })); return; }
  req.params = { n: m[1] };
  req.query = {};
  const shim = {
    setHeader(k, v) { res.setHeader(k, v); },
    status(code) { res.statusCode = code; return shim; },
    json(body) { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(body)); },
  };
  chapterDefault(req, shim).catch((err) => {
    res.writeHead(500, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'server_error', message: String(err && err.message) }));
  });
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const baseUrl = `http://127.0.0.1:${port}`;
console.log('serving real chapter handler at', baseUrl);

const results = await compareContent({ baseUrl, cookie });
const lockedOk = results.locked.filter((r) => r.ok).length;
const unlockedOk = results.unlocked.filter((r) => r.ok).length;
console.log(`locked checks: ${lockedOk}/20 passed (logged-out fetch must be 401/403 with zero lesson bytes)`);
for (const r of results.locked.filter((x) => !x.ok)) console.log(`  FAIL ch ${r.chapter}: status ${r.status}, ${r.bytes} bytes, leaks: ${r.leaks.join(', ')}`);
console.log(`unlocked checks: ${unlockedOk}/20 byte-identical`);
for (const r of results.unlocked.filter((x) => !x.ok)) console.log(`  FAIL ch ${r.chapter}: status ${r.status}, identical=${r.identical}`);
console.log(results.failures.length === 0 ? 'COMPARE PASSED' : `COMPARE FAILED: ${results.failures.length} failure(s)`);
server.close();
await pool.end();
process.exit(results.failures.length === 0 ? 0 : 1);
