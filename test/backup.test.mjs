import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { createFakeDb } from './helpers/fake-db.mjs';
import { exportDatabase, backupFileName, BACKUP_TABLES, runBackup, uploadToBlob } from '../api/_lib/backup.js';

test('backup: exports every table with row counts', async () => {
  const db = createFakeDb();
  db.seed('users', { email: 'a@example.com', password_hash: 'x', display_name: 'A' });
  const { exportedAt, rowCounts } = await exportDatabase(db);
  assert.ok(exportedAt);
  for (const table of BACKUP_TABLES) assert.ok(table in rowCounts, `missing ${table}`);
  assert.equal(rowCounts.users, 1);
});

test('backup: gzipped payload round-trips to the same rows', async () => {
  const db = createFakeDb();
  db.seed('users', { email: 'a@example.com', password_hash: 'x', display_name: 'A' });
  const { gzipped } = await exportDatabase(db);
  const parsed = JSON.parse(zlib.gunzipSync(gzipped).toString('utf8'));
  assert.equal(parsed.tables.users[0].email, 'a@example.com');
});

test('backup: file names are timestamped and sortable', () => {
  const name = backupFileName('2026-12-09T12:00:00.000Z');
  assert.match(name, /^lpa-backup-2026-12-09T12-00-00-000Z\.json\.gz$/);
});

test('backup: exportDatabase refuses a table outside the allowlist (N9)', async () => {
  const db = createFakeDb();
  await assert.rejects(
    exportDatabase(db, ['users', 'sessions; DROP TABLE users;--']),
    /Refusing to export unknown table/,
  );
});

test('backup: runBackup without a Blob token FAILS LOUDLY — no local-file fallback (B3c)', async () => {
  const db = createFakeDb();
  const prev = process.env.BLOB_READ_WRITE_TOKEN;
  delete process.env.BLOB_READ_WRITE_TOKEN;
  try {
    await assert.rejects(runBackup(db), /BLOB_READ_WRITE_TOKEN is not set/);
  } finally {
    if (prev === undefined) delete process.env.BLOB_READ_WRITE_TOKEN;
    else process.env.BLOB_READ_WRITE_TOKEN = prev;
  }
});

test('backup: uploadToBlob uploads via the @vercel/blob SDK (B3a) — put is called with the token', async () => {
  const db = createFakeDb();
  const calls = [];
  const fakePut = async (fileName, body, opts) => {
    calls.push({ fileName, body, opts });
    return { url: `https://blob.example.test/${fileName}` };
  };
  const out = await runBackup(db, { blobToken: 'vercel_blob_rw_test_token', put: fakePut });
  assert.equal(out.stored, 'vercel-blob');
  assert.match(out.url, /^https:\/\/blob\.example\.test\/lpa-backup-.*\.json\.gz$/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].opts.token, 'vercel_blob_rw_test_token');
  assert.equal(calls[0].opts.access, 'public');
  assert.equal(calls[0].opts.contentType, 'application/gzip');
  assert.equal(calls[0].fileName, out.fileName);
  // The uploaded payload is the gzipped export, not an empty placeholder.
  const parsed = JSON.parse(zlib.gunzipSync(calls[0].body).toString('utf8'));
  assert.ok('tables' in parsed);
});

test('backup: uploadToBlob without a token throws before any upload attempt', async () => {
  await assert.rejects(uploadToBlob({ fileName: 'x.json.gz', gzipped: Buffer.from('x'), token: '' }), /BLOB_READ_WRITE_TOKEN/);
});
