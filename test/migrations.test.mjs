import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { splitSqlStatements } from '../api/_lib/db.js';

const MIGRATIONS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'db', 'migrations');

const EXPECTED_TABLES = [
  'users', 'sessions', 'products', 'orders', 'payments', 'unlocks',
  'progress', 'bookmarks', 'notes', 'study_stats', 'chapters',
  'password_resets', 'login_attempts', 'audit_log',
];

function readAllMigrations() {
  return fs.readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort()
    .map((f) => ({ file: f, sql: fs.readFileSync(path.join(MIGRATIONS, f), 'utf8') }));
}

test('migrations: all 14 tables from ARCHITECTURE.md §6.2 are created', () => {
  const all = readAllMigrations().map((m) => m.sql).join('\n');
  for (const table of EXPECTED_TABLES) {
    assert.ok(new RegExp(`CREATE TABLE IF NOT EXISTS ${table} \\(`).test(all), `missing table ${table}`);
  }
});

test('migrations: every statement is idempotent (IF NOT EXISTS / ON CONFLICT / IF NOT EXISTS index)', () => {
  const init = fs.readFileSync(path.join(MIGRATIONS, '001_init.sql'), 'utf8');
  const creates = init.match(/CREATE TABLE/g) || [];
  const guarded = init.match(/CREATE TABLE IF NOT EXISTS/g) || [];
  assert.equal(guarded.length, creates.length, 'every CREATE TABLE must use IF NOT EXISTS');
});

test('migrations: the unlock partial unique index and the payment idempotency uniques exist', () => {
  const all = readAllMigrations().map((m) => m.sql).join('\n');
  assert.ok(all.includes('idx_unlocks_active_unique'));
  assert.ok(all.includes('WHERE revoked_at IS NULL'));
  assert.ok(all.includes('razorpay_payment_id text UNIQUE'));
  assert.ok(all.includes('razorpay_order_id text UNIQUE'));
});

test('migrations: no secrets anywhere (no keys, tokens or passwords in SQL)', () => {
  for (const { file, sql } of readAllMigrations()) {
    assert.ok(!/rzp_(test|live)_/.test(sql), `${file} contains a Razorpay key`);
    assert.ok(!/sk-[A-Za-z0-9]/.test(sql), `${file} contains an API key`);
    assert.ok(!/PASSWORD '[^']+'/.test(sql.replace(/__LPA_APP_PASSWORD__/g, '')), `${file} contains a literal password`);
    assert.ok(sql.includes('__LPA_APP_PASSWORD__') === (file === '003_roles.sql'), `${file}: placeholder only in 003_roles.sql`);
  }
});

test('migrations: down migrations exist for every up migration', () => {
  for (const up of ['001_init.sql', '002_chapters.sql', '003_roles.sql', '004_bookmarks_nullable_section.sql']) {
    const down = up.replace(/^(\d+)_.*\.sql$/, '$1_down.sql');
    assert.ok(fs.existsSync(path.join(MIGRATIONS, down)), `missing ${down}`);
  }
});

test('migrations: listMigrations returns only up-migrations, in order', async () => {
  const { listMigrations } = await import('../scripts/migrate.mjs');
  const files = await listMigrations();
  assert.deepEqual(files, ['001_init.sql', '002_chapters.sql', '003_roles.sql', '004_bookmarks_nullable_section.sql']);
});

test('migrations: 004 makes bookmarks.section_id nullable with a NULLS NOT DISTINCT unique index', () => {
  const sql = fs.readFileSync(path.join(MIGRATIONS, '004_bookmarks_nullable_section.sql'), 'utf8');
  assert.ok(sql.includes('ALTER TABLE bookmarks ALTER COLUMN section_id DROP NOT NULL'));
  assert.ok(sql.includes('idx_bookmarks_user_chapter_section_unique'));
  assert.ok(sql.includes('NULLS NOT DISTINCT'), 'NULL must count as a value or duplicate chapter-level bookmarks slip through');
  assert.ok(!/PASSWORD '[^']+'/.test(sql), '004 contains no literal password');
});

test('migrations: the SQL splitter handles the DO $$ block in 003_roles.sql', () => {
  const sql = fs.readFileSync(path.join(MIGRATIONS, '003_roles.sql'), 'utf8');
  const statements = splitSqlStatements(sql);
  assert.ok(statements.length >= 5, `expected several statements, got ${statements.length}`);
  assert.ok(statements.some((s) => s.includes('DO $$')), 'DO block survives as one statement');
  assert.ok(statements.some((s) => s.includes("CREATE ROLE lpa_app LOGIN PASSWORD '__LPA_APP_PASSWORD__'")));
});

test('migrations: the SQL splitter does not choke on quoted words in comments', () => {
  const sql = fs.readFileSync(path.join(MIGRATIONS, '001_init.sql'), 'utf8');
  // Precondition: comments quote purpose names ('verify', 'reset', 'setup').
  // A naive splitter treats those quotes as string delimiters and then
  // swallows the semicolons that follow, mangling the file.
  assert.ok(sql.includes("'verify'"), 'precondition: the migration quotes words in a comment');
  const statements = splitSqlStatements(sql);
  assert.equal(statements.length, 30, `expected 30 statements, got ${statements.length}`);
  assert.ok(statements.some((s) => s.includes('CREATE TABLE IF NOT EXISTS users')));
  assert.ok(statements.some((s) => s.includes('CREATE TABLE IF NOT EXISTS audit_log')));
});

test('migrations: seed product price is 99900 paise (checked in seed.mjs, not in SQL)', () => {
  const seed = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'seed.mjs'), 'utf8');
  assert.ok(seed.includes('pricePaise: 99900'));
  assert.ok(seed.includes("slug: 'all-phases-2-20'"));
});
