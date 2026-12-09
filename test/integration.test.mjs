// integration.test.mjs — REAL Postgres tests. Skipped unless DATABASE_URL is set.
// Usage: DATABASE_URL=postgres://user:pass@localhost:5432/lpa_merged_test npm run test:integration
// DATABASE_URL MUST point at a disposable test database: this file applies
// the migrations, writes test users/orders, and truncates the app tables at
// the end. Never point it at a database holding real users or payments.
// Without DATABASE_URL every test in this file is SKIPPED and reported as
// such — that is honest, not a pass. (See README.md "What is NOT VERIFIED".)
//
// ROLE REQUIREMENT (nit N-R2-2, fixed Phase 3): the suite must run as a
// NON-superuser role that cannot create roles. Migration 003_roles.sql
// creates/alters the lpa_app role, so as a superuser (or any role with
// CREATEROLE) it applies instead of failing loudly — which breaks the N14
// test, and on re-runs breaks the migrations test (003 is then
// already-applied, not skipped-no-lpa-app-password). As a plain
// non-superuser the suite is 9/9 (verified 2026-12-09, round-2 review).
//
// This file is now role-agnostic instead of merely documenting that:
//   1. test.before() checks the connecting role (pg_roles: rolsuper OR
//      rolcreaterole). If it is privileged, the suite provisions its OWN
//      scratch role (lpa_int_<hex>, LOGIN, no superuser/createdb/
//      createrole) with a random in-memory password — never written to any
//      file, report or environment variable — plus a scratch database
//      owned by that role, and runs the whole suite against the scratch
//      database. test.after() drops the scratch database and role again.
//   2. If scratch provisioning fails (e.g. a hosted role that cannot
//      create roles at all), every test SKIPS cleanly via t.skip() with a
//      message naming the role and the README section — never a failure.
// So: non-superuser → 9/9 directly; superuser → 9/9 via the scratch role
// (or a clean documented skip if provisioning is impossible). The Neon
// default role is a superuser-like owner role, so a Neon integration run
// takes path 1 or 2 above — it never fails on role-sensitivity.
//
// Merged tree: Phase 1's six integration tests + Phase 2's five, adapted
// to the merged handler style (handle(ctx, req)), the merged import
// (200 rows, ch. 1–20 metadata-only with content_html NULL), and the
// merged chapter route (/api/content/chapter/:n, snake_case).

import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import crypto from 'node:crypto';
import { migrate } from '../scripts/migrate.mjs';
import { seed } from '../scripts/seed.mjs';
import { importContent } from '../scripts/import-content.mjs';
import { extractAll } from '../scripts/content-extract.mjs';
import { testCtx } from '../api/_lib/vercel.js';
import { call, TEST_PAYMENT_CONFIG, fakeRazorpay } from './helpers/flow.mjs';
import { dbFromPool, getSslConfig } from '../api/_lib/db.js';
import { handle as signup } from '../api/auth/signup.js';
import { handle as signin } from '../api/auth/signin.js';
import { handle as verifyEmail } from '../api/auth/verify-email.js';
import { handle as me } from '../api/auth/me.js';
import { handle as progress } from '../api/me/progress.js';
import { handle as bookmarks } from '../api/me/bookmarks.js';
import { handle as chapter } from '../api/content/chapter/[n].js';
import { handle as contentIndex } from '../api/content/index.js';
import { handle as phase } from '../api/content/phase/[n].js';
import { handle as createOrder } from '../api/payments/create-order.js';
import { handle as verify } from '../api/payments/verify.js';
import { handle as listPayments } from '../api/admin/payments.js';
import { handle as changeRole } from '../api/admin/users/[id]/role.js';
import { exportDatabase } from '../api/_lib/backup.js';

const DATABASE_URL = process.env.DATABASE_URL;
const SKIP = !DATABASE_URL;

// The URL the suite actually runs against: DATABASE_URL as given, unless
// test.before() switched to a scratch database (superuser connection).
let ACTIVE_DATABASE_URL = DATABASE_URL;
// Set when the suite must skip cleanly (superuser + scratch provisioning
// impossible). Every test checks it first via integrationTest().
let roleSkipReason = null;
// Scratch role/database created by test.before() for a superuser
// connection; dropped again by test.after(). Null otherwise.
let scratch = null;

let pool;
let db;

// Like test(), but honours the role-skip: a superuser connection that
// cannot provision a scratch role skips every test with a clear message
// instead of failing the suite.
function integrationTest(name, fn) {
  test(name, { skip: SKIP }, async (t) => {
    if (roleSkipReason) {
      t.skip(roleSkipReason);
      return;
    }
    await fn();
  });
}

test.before(async () => {
  if (SKIP) return;
  const admin = new pg.Client({ connectionString: DATABASE_URL, ssl: getSslConfig(DATABASE_URL) });
  await admin.connect();
  try {
    const { rows: [meRow] } = await admin.query(
      'SELECT current_user AS user, (rolsuper OR rolcreaterole) AS privileged FROM pg_roles WHERE rolname = current_user',
    );
    if (meRow.privileged) {
      // Privileged connection: provision a scratch non-superuser role +
      // scratch database owned by it, and run the suite there.
      const suffix = crypto.randomBytes(4).toString('hex');
      const role = `lpa_int_${suffix}`;
      const database = `lpa_int_${suffix}`;
      // Random password, in-memory only: base64url has no characters that
      // need escaping in SQL or in a URL, and it is never written anywhere.
      const password = crypto.randomBytes(24).toString('base64url');
      try {
        await admin.query(`CREATE ROLE "${role}" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD '${password}'`);
        await admin.query(`CREATE DATABASE "${database}" OWNER "${role}"`);
      } catch (err) {
        // Best-effort cleanup of a half-provisioned scratch pair, then skip.
        // A failed DROP is logged, not swallowed: a leaked scratch pair
        // must leave a record (N-P3-7).
        await admin.query(`DROP DATABASE IF EXISTS "${database}"`).catch((dropErr) => {
          console.error(`integration: scratch cleanup DROP DATABASE "${database}" failed:`, dropErr.message);
        });
        await admin.query(`DROP ROLE IF EXISTS "${role}"`).catch((dropErr) => {
          console.error(`integration: scratch cleanup DROP ROLE "${role}" failed:`, dropErr.message);
        });
        roleSkipReason =
          `integration suite skipped: DATABASE_URL connects as privileged role '${meRow.user}' ` +
          `(superuser or CREATEROLE) and a scratch non-superuser role could not be created (${err.message}). ` +
          'Run the suite as a plain non-superuser role — see README.md "Integration tests and the database role".';
        return;
      }
      scratch = { role, database };
      try {
        const url = new URL(DATABASE_URL);
        url.username = role;
        url.password = password;
        url.pathname = `/${database}`;
        ACTIVE_DATABASE_URL = url.toString();
      } catch (err) {
        // A DATABASE_URL that URL cannot parse (e.g. a hostless Unix-socket
        // URL) cannot be rewritten for the scratch role. Drop the scratch
        // pair and skip cleanly instead of failing the suite. The URL value
        // itself is never printed here — it may contain a password.
        // A failed DROP is logged, not swallowed (N-P3-7).
        await admin.query(`DROP DATABASE IF EXISTS "${database}"`).catch((dropErr) => {
          console.error(`integration: scratch cleanup DROP DATABASE "${database}" failed:`, dropErr.message);
        });
        await admin.query(`DROP ROLE IF EXISTS "${role}"`).catch((dropErr) => {
          console.error(`integration: scratch cleanup DROP ROLE "${role}" failed:`, dropErr.message);
        });
        scratch = null;
        roleSkipReason =
          `integration suite skipped: DATABASE_URL could not be parsed to rewrite it for the scratch role (${err.message}). ` +
          'Use a host-based DATABASE_URL (e.g. postgresql://user@127.0.0.1:5432/db?sslmode=disable) or run as a plain non-superuser role — see README.md "Integration tests and the database role".';
        return;
      }
    }
    // Plain non-superuser: run as given (ACTIVE_DATABASE_URL unchanged).
  } finally {
    await admin.end();
  }
  pool = new pg.Pool({ connectionString: ACTIVE_DATABASE_URL, max: 2, ssl: getSslConfig(ACTIVE_DATABASE_URL) });
  db = dbFromPool(pool);
});

test.after(async () => {
  if (SKIP || roleSkipReason) return;
  try {
    const tables = ['login_attempts', 'audit_log', 'rate_limits', 'password_resets', 'sessions', 'progress', 'bookmarks', 'notes', 'study_stats', 'unlocks', 'payments', 'orders', 'products', 'chapters', 'users'];
    for (const t of tables) await db.query(`TRUNCATE TABLE ${t} CASCADE`);
  } catch (err) {
    // Best-effort cleanup only: a failed TRUNCATE (e.g. a run that stopped
    // before migrations applied, so the tables do not exist yet) must not
    // skip the scratch-pair drop below — that leaked pairs silently.
    console.error('integration: test.after TRUNCATE failed (continuing to drop the scratch pair):', err.message);
  }
  try {
    await pool.end();
  } catch (err) {
    console.error('integration: test.after pool.end failed:', err.message);
  }
  if (scratch) {
    // Drop the scratch database and role (admin reconnect on the original URL).
    const admin = new pg.Client({ connectionString: DATABASE_URL, ssl: getSslConfig(DATABASE_URL) });
    await admin.connect();
    try {
      await admin.query(`DROP DATABASE IF EXISTS "${scratch.database}"`);
      await admin.query(`DROP ROLE IF EXISTS "${scratch.role}"`);
    } finally {
      await admin.end();
    }
    scratch = null;
  }
});

function ctx(extraConfig = {}) {
  const { ctx: c, sent } = testCtx({ db, config: { contentBase: process.env.CONTENT_BASE || '', ...extraConfig } });
  return { ctx: c, sent };
}

async function signinCookie(c, email, password) {
  const login = await call(signin, c, { method: 'POST', headers: {}, query: {}, body: { email, password } });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  return login.headers['set-cookie'].split(';')[0];
}

integrationTest('integration: migrations apply cleanly and re-running is a no-op', async () => {
  const first = await migrate({ databaseUrl: ACTIVE_DATABASE_URL });
  assert.ok(first.some((r) => r.file === '001_init.sql' && (r.status === 'applied' || r.status === 'already-applied')));
  assert.ok(first.some((r) => r.file === '002_chapters.sql'));
  assert.ok(first.some((r) => r.file === '003_roles.sql' && r.status === 'skipped-no-lpa-app-password'),
    '003 is skipped without LPA_APP_PASSWORD — the API runs as the owner role (see README Known gap)');
  const second = await migrate({ databaseUrl: ACTIVE_DATABASE_URL });
  assert.ok(second.filter((r) => r.status === 'applied').length === 0, 'second run must apply nothing');
  const { rows } = await db.query('SELECT version FROM schema_migrations ORDER BY version');
  assert.ok(rows.map((r) => r.version).includes('001_init.sql'));
});

integrationTest('integration: 003 as a non-superuser fails LOUDLY with the superuser message (N14)', async () => {
  await assert.rejects(
    migrate({ databaseUrl: ACTIVE_DATABASE_URL, lpaAppPassword: 'fresh-local-only-password-never-reused' }),
    /must run as a superuser\/owner role/,
  );
});

integrationTest('integration: seed creates the ₹999 product', async () => {
  const out = await seed({ databaseUrl: ACTIVE_DATABASE_URL });
  assert.equal(out.product.slug, 'all-phases-2-20');
  assert.equal(out.product.price_paise, 99900);
});

integrationTest('integration: signup -> signin -> me -> progress works against real Postgres', async () => {
  const { ctx: c } = ctx();
  const s = await call(signup, c, { method: 'POST', headers: {}, query: {}, body: { email: 'int@example.com', password: 'integration test phrase', displayName: 'Int' } });
  assert.equal(s.status, 201);
  const cookie = await signinCookie(c, 'int@example.com', 'integration test phrase');
  const who = await call(me, c, { method: 'GET', headers: { cookie }, query: {}, body: undefined });
  assert.equal(who.status, 200);
  const put = await call(progress, c, { method: 'PUT', headers: { cookie }, query: {}, body: { completedChapters: [1, 2], studySeconds: 120 } });
  assert.deepEqual(put.body.completedChapters, [1, 2]);
  const got = await call(progress, c, { method: 'GET', headers: { cookie }, query: {}, body: undefined });
  assert.deepEqual(got.body.completedChapters, [1, 2]);
  const { rows } = await db.query('SELECT count(*)::int AS n FROM users WHERE email = $1', ['int@example.com']);
  assert.equal(rows[0].n, 1);
});

integrationTest('integration: import-content writes 200 rows — 21–40 byte-identical, 1–20 metadata-only with NULL html', async () => {
  const out = await importContent({ databaseUrl: ACTIVE_DATABASE_URL, baseDir: process.env.CONTENT_BASE || undefined });
  assert.equal(out.written, 200);
  assert.equal(out.totalSections, 1031);
  assert.equal(out.totalMcqs, 578);
  const { rows } = await db.query('SELECT count(*)::int AS n FROM chapters WHERE status = $1', ['live']);
  assert.equal(rows[0].n, 40);
  const free = await db.query('SELECT count(*)::int AS n FROM chapters WHERE chapter_no <= 20 AND content_html IS NULL AND content_sha256 IS NULL');
  assert.equal(free.rows[0].n, 20, 'chapters 1–20 exist as metadata rows with NULL content_html');
  const locked = await db.query('SELECT chapter_no, title, section_count, mcq_count, word_count, content_html, content_sha256 FROM chapters WHERE chapter_no BETWEEN 21 AND 40 ORDER BY chapter_no');
  assert.equal(locked.rows.length, 20);
  const src = extractAll('content-source').chapters;
  for (const row of locked.rows) {
    const s = src.find((c) => c.chapter_no === row.chapter_no);
    assert.ok(s, `chapter ${row.chapter_no} in the source`);
    assert.equal(row.title, s.title);
    assert.equal(row.section_count, s.section_count);
    assert.equal(row.mcq_count, s.mcq_count);
    assert.equal(row.word_count, s.word_count);
    assert.equal(row.content_html, s.content_html, `chapter ${row.chapter_no} must be byte-identical`);
    assert.equal(row.content_sha256, s.content_sha256);
  }
  // Re-running the import is a no-op (same rows, still 200).
  await importContent({ databaseUrl: ACTIVE_DATABASE_URL, baseDir: process.env.CONTENT_BASE || undefined });
  const again = await db.query('SELECT count(*)::int AS n FROM chapters');
  assert.equal(again.rows[0].n, 200);
});

integrationTest('integration: the real chapter endpoint gates on the real unlock (401 / 403-zero-bytes / 200-exact-bytes)', async () => {
  const { ctx: c } = ctx();
  const cookie = await signinCookie(c, 'int@example.com', 'integration test phrase');

  // No session → 401, no content bytes.
  const anon = await call(chapter, c, { method: 'GET', headers: {}, query: { n: '25' }, body: undefined });
  assert.equal(anon.status, 401);
  assert.equal(anon.body.content_html, undefined);

  // Session, no unlock → 403, no content bytes.
  const locked = await call(chapter, c, { method: 'GET', headers: { cookie }, query: { n: '25' }, body: undefined });
  assert.equal(locked.status, 403);
  assert.equal(locked.body.error, 'locked');
  assert.equal(locked.body.content_html, undefined);
  assert.ok(!JSON.stringify(locked.body).includes('Inheritance'));

  // Grant the unlock, then the exact bytes come back.
  const { rows: [user] } = await db.query('SELECT id FROM users WHERE email = $1', ['int@example.com']);
  const { rows: [product] } = await db.query('SELECT id FROM products WHERE slug = $1', ['all-phases-2-20']);
  await db.query(
    `INSERT INTO unlocks (user_id, product_id, granted_by) VALUES ($1, $2, 'payment')
     ON CONFLICT (user_id, product_id) WHERE revoked_at IS NULL DO NOTHING`,
    [user.id, product.id],
  );
  const open = await call(chapter, c, { method: 'GET', headers: { cookie }, query: { n: '25' }, body: undefined });
  assert.equal(open.status, 200);
  const src = extractAll('content-source').chapters.find((x) => x.chapter_no === 25);
  assert.equal(open.body.content_html, src.content_html);
  assert.equal(open.body.content_sha256, src.content_sha256);
  assert.equal(open.body.source, 'database');

  // Free chapters stay open without a session (metadata only).
  const free = await call(chapter, c, { method: 'GET', headers: {}, query: { n: '3' }, body: undefined });
  assert.equal(free.status, 200);
  assert.equal(free.body.content_html, null);
  assert.equal(free.body.source, 'static');

  // Chapter 41 is not written yet: 404 even for an unlocked user.
  const missing = await call(chapter, c, { method: 'GET', headers: { cookie }, query: { n: '41' }, body: undefined });
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error, 'not_available');
});

integrationTest('integration: the real content index lists 200 chapters', async () => {
  const { ctx: c } = ctx();
  const res = await call(contentIndex, c, { method: 'GET', headers: {}, query: {}, body: undefined });
  assert.equal(res.status, 200);
  assert.equal(res.body.chapters.length, 200);
  assert.equal(res.body.chapters.find((x) => x.chapter_no === 21).status, 'live');
  assert.equal(res.body.chapters.find((x) => x.chapter_no === 41).status, 'not-available');
  assert.equal(res.body.chapters.find((x) => x.chapter_no === 41).title, 'Section 9 CPC — jurisdiction of Civil Courts',
    'the merged import fills chapters 41–200 with their roadmap titles');
});

integrationTest('integration: the phase endpoint returns real totals from the imported rows (Phase 3)', async () => {
  const { ctx: c } = ctx();
  const p3 = await call(phase, c, { method: 'GET', headers: {}, query: { n: '3' }, body: undefined });
  assert.equal(p3.status, 200);
  assert.equal(p3.body.phase_no, 3);
  assert.equal(p3.body.title_en, 'Identification of substantive legal rights');
  assert.equal(p3.body.title_pa, 'ਕਾਨੂੰਨੀ ਹੱਕਾਂ ਦੀ ਪਛਾਣ');
  assert.equal(p3.body.status, 'live');
  assert.equal(p3.body.free, false);
  assert.equal(p3.body.requires_unlock, true);
  assert.equal(p3.body.chapters.length, 10);
  assert.equal(p3.body.section_count, 251, 'Phase 3 has 251 stored teaching sections (ch. 30 has 26)');
  assert.equal(p3.body.mcq_count, 100);
  assert.equal(p3.body.word_count, 51400, 'Phase 3 word total from the extracted source');
  assert.ok(!JSON.stringify(p3.body).includes('content_html'), 'metadata only — no lesson text');
  const p5 = await call(phase, c, { method: 'GET', headers: {}, query: { n: '5' }, body: undefined });
  assert.equal(p5.status, 200);
  assert.equal(p5.body.status, 'not-available');
  assert.equal(p5.body.section_count, 0, 'outline-only chapters import with zero counts');
  assert.equal(p5.body.chapters.length, 10);
});

integrationTest('integration: 004 — chapter-level bookmarks (section_id NULL) on real Postgres', async () => {
  const { ctx: c } = ctx();
  const s = await call(signup, c, { method: 'POST', headers: {}, query: {}, body: { email: 'bm@example.com', password: 'integration test phrase', displayName: 'Bm' } });
  assert.equal(s.status, 201);
  const cookie = await signinCookie(c, 'bm@example.com', 'integration test phrase');
  // Migration 004 applied: the nullable column + NULLS NOT DISTINCT index exist.
  const idx = await db.query(
    "SELECT indexdef FROM pg_indexes WHERE tablename = 'bookmarks' AND indexname = 'idx_bookmarks_user_chapter_section_unique'",
  );
  assert.equal(idx.rows.length, 1);
  assert.ok(idx.rows[0].indexdef.includes('NULLS NOT DISTINCT'));
  // Chapter-level bookmark stores and returns sectionId null…
  const add = await call(bookmarks, c, { method: 'POST', headers: { cookie }, query: {}, body: { chapterNo: 5, sectionId: null } });
  assert.equal(add.status, 201, JSON.stringify(add.body));
  // …a duplicate POST is a no-op (the unique index treats NULL as a value)…
  await call(bookmarks, c, { method: 'POST', headers: { cookie }, query: {}, body: { chapterNo: 5, sectionId: null } });
  // …a section bookmark on the same chapter coexists…
  const addSec = await call(bookmarks, c, { method: 'POST', headers: { cookie }, query: {}, body: { chapterNo: 5, sectionId: 'c5-3' } });
  assert.equal(addSec.status, 201);
  const list = await call(bookmarks, c, { method: 'GET', headers: { cookie }, query: {}, body: undefined });
  assert.equal(list.body.bookmarks.length, 2);
  // …and DELETE with null removes only the chapter-level row.
  const del = await call(bookmarks, c, { method: 'DELETE', headers: { cookie }, query: {}, body: { chapterNo: 5, sectionId: null } });
  assert.equal(del.status, 200);
  const after = await call(bookmarks, c, { method: 'GET', headers: { cookie }, query: {}, body: undefined });
  assert.equal(after.body.bookmarks.length, 1);
  assert.equal(after.body.bookmarks[0].sectionId, 'c5-3');
});

integrationTest('integration: a double verify writes one payment and one unlock (real ON CONFLICT)', async () => {
  const { ctx: c, sent } = ctx(TEST_PAYMENT_CONFIG);
  c.razorpay = fakeRazorpay({
    fetchPayments: {
      pay_int_1: { id: 'pay_int_1', order_id: 'order_test_1', amount: 99900, currency: 'INR', method: 'upi', status: 'captured' },
    },
  });
  const s = await call(signup, c, { method: 'POST', headers: {}, query: {}, body: { email: 'payer@example.in', password: 'integration test phrase', displayName: 'Payer' } });
  assert.equal(s.status, 201);
  const mail = sent.find((m) => m.text && m.text.includes('verify-email'));
  const token = mail.text.match(/token=([0-9a-f]+)/)[1];
  const v = await call(verifyEmail, c, { method: 'GET', headers: {}, query: { token }, body: undefined });
  assert.equal(v.status, 200);
  const cookie = await signinCookie(c, 'payer@example.in', 'integration test phrase');

  const orderRes = await call(createOrder, c, { method: 'POST', headers: { cookie }, query: {}, body: {} });
  assert.equal(orderRes.status, 201, JSON.stringify(orderRes.body));
  const orderId = orderRes.body.order_id;
  const paymentId = 'pay_int_1';
  const sig = crypto.createHmac('sha256', TEST_PAYMENT_CONFIG.razorpayKeySecret).update(`${orderId}|${paymentId}`).digest('hex');
  const body = { razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: sig };
  for (let i = 0; i < 2; i += 1) {
    const res = await call(verify, c, { method: 'POST', headers: { cookie }, query: {}, body });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(res.body.unlocked, ['all-phases-2-20']);
  }
  const payments = await db.query('SELECT count(*)::int AS n FROM payments WHERE razorpay_payment_id = $1', [paymentId]);
  assert.equal(payments.rows[0].n, 1, 'one payment row after two verifies');
  const { rows: [payer] } = await db.query('SELECT id FROM users WHERE email = $1', ['payer@example.in']);
  const unlocks = await db.query('SELECT count(*)::int AS n FROM unlocks WHERE user_id = $1 AND revoked_at IS NULL', [payer.id]);
  assert.equal(unlocks.rows[0].n, 1, 'one active unlock after two verifies');
  const orders = await db.query('SELECT status, amount_paise FROM orders WHERE razorpay_order_id = $1', [orderId]);
  assert.equal(orders.rows[0].status, 'paid');
  assert.equal(orders.rows[0].amount_paise, 99900);
});

integrationTest('integration: admin payments ?status= filter works on real Postgres (B-P3-1)', async () => {
  const { ctx: c } = ctx();
  const s = await call(signup, c, { method: 'POST', headers: {}, query: {}, body: { email: 'adminpay@example.com', password: 'integration test phrase', displayName: 'AdminPay' } });
  assert.equal(s.status, 201);
  // Promote to owner directly: the role endpoint itself refuses to
  // promote the caller, and the suite starts with no owner at all.
  await db.query("UPDATE users SET role = 'owner' WHERE email = $1", ['adminpay@example.com']);
  const cookie = await signinCookie(c, 'adminpay@example.com', 'integration test phrase');
  // Two payments with different statuses, owned by the same buyer.
  await db.query(
    `INSERT INTO products (slug, name, price_paise) VALUES ('all-phases-2-20', 'All Phases 2-20', 99900)
     ON CONFLICT (slug) DO NOTHING`,
  );
  const { rows: [buyer] } = await db.query('SELECT id FROM users WHERE email = $1', ['adminpay@example.com']);
  const { rows: [product] } = await db.query('SELECT id FROM products WHERE slug = $1', ['all-phases-2-20']);
  const { rows: [order] } = await db.query(
    `INSERT INTO orders (user_id, product_id, razorpay_order_id, amount_paise, status)
     VALUES ($1, $2, 'order_int_payfilter', 99900, 'paid') RETURNING id`,
    [buyer.id, product.id],
  );
  await db.query(
    `INSERT INTO payments (order_id, razorpay_payment_id, amount_paise, method, status)
     VALUES ($1, 'pay_int_captured', 99900, 'upi', 'captured'),
            ($1, 'pay_int_refunded', 99900, 'upi', 'refunded')`,
    [order.id],
  );
  // The handler's totals must match a direct count on real Postgres —
  // the count query is the one that referenced the undefined alias `p`.
  for (const status of ['captured', 'refunded']) {
    const counted = await db.query('SELECT count(*)::int AS n FROM payments WHERE status = $1', [status]);
    const res = await call(listPayments, c, { method: 'GET', headers: { cookie }, query: { status }, body: undefined });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.total, counted.rows[0].n, `total for status=${status} must match the real count`);
    assert.ok(res.body.payments.length > 0);
    assert.ok(res.body.payments.every((p) => p.status === status), 'every returned payment must have the requested status');
  }
});

integrationTest('integration: two owners demoting each other concurrently leave at least one owner (B-P3-2)', async () => {
  const { ctx: c } = ctx();
  const mkOwner = async (email) => {
    const s = await call(signup, c, { method: 'POST', headers: {}, query: {}, body: { email, password: 'integration test phrase', displayName: email.split('@')[0] } });
    assert.equal(s.status, 201);
    await db.query("UPDATE users SET role = 'owner' WHERE email = $1", [email]);
    const cookie = await signinCookie(c, email, 'integration test phrase');
    const { rows: [row] } = await db.query('SELECT id FROM users WHERE email = $1', [email]);
    return { id: row.id, cookie };
  };
  const o1 = await mkOwner('race1@example.com');
  const o2 = await mkOwner('race2@example.com');
  // Other tests in this file may have created owners too (the B-P3-1
  // test promotes its buyer), so the count is asserted relatively:
  // exactly one demotion lands, at least one owner remains.
  const before = await db.query("SELECT count(*)::int AS n FROM users WHERE role = 'owner'");
  // Both owners demote each other at the same time. At most one demotion
  // may land; at least one owner must remain.
  const [r1, r2] = await Promise.all([
    call(changeRole, c, { method: 'POST', headers: { cookie: o1.cookie }, query: {}, params: { id: o2.id }, body: { role: 'admin' } }),
    call(changeRole, c, { method: 'POST', headers: { cookie: o2.cookie }, query: {}, params: { id: o1.id }, body: { role: 'admin' } }),
  ]);
  const statuses = [r1.status, r2.status].sort();
  assert.deepEqual(statuses, [200, 403], `expected one demotion to succeed and one to be refused, got ${r1.status}/${r2.status}: ${JSON.stringify(r1.body)} / ${JSON.stringify(r2.body)}`);
  const refused = r1.status === 403 ? r1 : r2;
  // Which 403 code appears is timing: 'last_owner' when both requests
  // passed the owner check before either committed (the guard working),
  // 'insufficient_role' when the other demotion landed first and the
  // actor was already an admin. Either way the invariant below is what
  // matters — and on unfixed code this test fails because BOTH return
  // 200 and zero owners remain.
  assert.ok(['last_owner', 'insufficient_role'].includes(refused.body.error), `unexpected refusal: ${JSON.stringify(refused.body)}`);
  const { rows } = await db.query("SELECT count(*)::int AS n FROM users WHERE role = 'owner'");
  assert.equal(rows[0].n, before.rows[0].n - 1, 'exactly one demotion must land');
  assert.ok(rows[0].n >= 1, 'at least one owner must remain after the race');
  const survivors = await db.query('SELECT id, role FROM users WHERE id = ANY($1)', [[o1.id, o2.id]]);
  assert.equal(survivors.rows.filter((r) => r.role === 'owner').length, 1, 'exactly one of the two racing owners is still an owner');
});

integrationTest('integration: backup export reads real row counts', async () => {
  const { rowCounts } = await exportDatabase(db);
  assert.ok(rowCounts.users >= 1);
  assert.ok(rowCounts.chapters === 200);
  assert.ok(rowCounts.products >= 1);
});
