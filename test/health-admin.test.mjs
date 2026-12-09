import test from 'node:test';
import assert from 'node:assert/strict';
import { makeCtx, authedCtx, authedReq, call } from './helpers/flow.mjs';
import { handle as health } from '../api/health.js';
import { handle as adminBackup } from '../api/admin/backup.js';

test('health: reports db up when DATABASE_URL is set and the DB answers', async () => {
  const { ctx } = makeCtx();
  ctx.config.databaseUrl = 'postgres://fake:5432/test';
  const res = await health(ctx, { method: 'GET', headers: {}, query: {}, body: undefined });
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.db, 'up');
});

test('health: reports not-configured without DATABASE_URL', async () => {
  const { ctx } = makeCtx();
  ctx.config.databaseUrl = '';
  const res = await health(ctx, { method: 'GET', headers: {}, query: {}, body: undefined });
  assert.equal(res.body.db, 'not-configured');
});

test('admin backup: anonymous gets 401, non-owner gets 403', async () => {
  const { ctx } = makeCtx();
  const anon = await call(adminBackup, ctx, { method: 'POST', headers: {}, query: {}, body: {} });
  assert.equal(anon.status, 401);
  const { ctx: userCtx, cookie } = await authedCtx();
  const user = await call(adminBackup, userCtx, { method: 'POST', headers: { cookie }, query: {}, body: {} });
  assert.equal(user.status, 403);
});

test('admin backup: owner POST uploads to Blob (B3) — no local file, no BACKUP_DIR', async () => {
  const { ctx, db } = makeCtx();
  const owner = db.seed('users', { email: 'owner@example.com', password_hash: 'x', display_name: 'Owner', role: 'owner', email_verified_at: new Date().toISOString() });
  const { createSession } = await import('../api/_lib/auth.js');
  const { token } = await createSession(db, owner.id, {});
  const prevToken = process.env.BLOB_READ_WRITE_TOKEN;
  process.env.BLOB_READ_WRITE_TOKEN = 'vercel_blob_rw_test_token';
  const uploads = [];
  ctx.blobPut = async (fileName, body, opts) => {
    uploads.push({ fileName, opts });
    return { url: `https://blob.example.test/${fileName}` };
  };
  try {
    const res = await call(adminBackup, ctx, { method: 'POST', headers: { cookie: `lpa_session=${token}` }, query: {}, body: {} });
    assert.equal(res.status, 200);
    assert.equal(res.body.backup.stored, 'vercel-blob');
    assert.match(res.body.backup.url, /^https:\/\/blob\.example\.test\//);
    assert.ok(res.body.backup.fileName.endsWith('.json.gz'));
    assert.equal(res.body.backup.rowCounts.users, 1);
    assert.equal(uploads.length, 1);
    assert.equal(uploads[0].opts.token, 'vercel_blob_rw_test_token');
  } finally {
    if (prevToken === undefined) delete process.env.BLOB_READ_WRITE_TOKEN;
    else process.env.BLOB_READ_WRITE_TOKEN = prevToken;
  }
});

test('admin backup: owner POST without a Blob token fails loudly (500), never silently local', async () => {
  const { ctx, db } = makeCtx();
  const owner = db.seed('users', { email: 'owner@example.com', password_hash: 'x', display_name: 'Owner', role: 'owner', email_verified_at: new Date().toISOString() });
  const { createSession } = await import('../api/_lib/auth.js');
  const { token } = await createSession(db, owner.id, {});
  const prevToken = process.env.BLOB_READ_WRITE_TOKEN;
  delete process.env.BLOB_READ_WRITE_TOKEN;
  try {
    const res = await call(adminBackup, ctx, { method: 'POST', headers: { cookie: `lpa_session=${token}` }, query: {}, body: {} });
    assert.equal(res.status, 500);
    assert.equal(res.body.error, 'internal_error', 'the handler fails closed without leaking the config detail');
    // The loud failure itself (with the token named) is proven at the
    // runBackup level in backup.test.mjs.
  } finally {
    if (prevToken === undefined) delete process.env.BLOB_READ_WRITE_TOKEN;
    else process.env.BLOB_READ_WRITE_TOKEN = prevToken;
  }
});

test('admin backup: GET with the cron secret triggers the backup (B3b — the cron is GET)', async () => {
  const { ctx, db } = makeCtx();
  const prevToken = process.env.BLOB_READ_WRITE_TOKEN;
  const prevCron = process.env.CRON_SECRET;
  process.env.BLOB_READ_WRITE_TOKEN = 'vercel_blob_rw_test_token';
  process.env.CRON_SECRET = 'test-cron-secret';
  ctx.blobPut = async (fileName) => ({ url: `https://blob.example.test/${fileName}` });
  try {
    const res = await call(adminBackup, ctx, { method: 'GET', headers: { authorization: 'Bearer test-cron-secret' }, query: {}, body: undefined });
    assert.equal(res.status, 200);
    assert.equal(res.body.backup.stored, 'vercel-blob');
    assert.equal(res.body.backup.rowCounts.users, 0);
    void db;
  } finally {
    if (prevToken === undefined) delete process.env.BLOB_READ_WRITE_TOKEN;
    else process.env.BLOB_READ_WRITE_TOKEN = prevToken;
    if (prevCron === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = prevCron;
  }
});

test('admin backup: GET without the cron secret is 401; other methods are 405', async () => {
  const { ctx } = makeCtx();
  const noAuth = await call(adminBackup, ctx, { method: 'GET', headers: {}, query: {}, body: undefined });
  assert.equal(noAuth.status, 401);
  const prevCron = process.env.CRON_SECRET;
  process.env.CRON_SECRET = 'test-cron-secret';
  try {
    const badBearer = await call(adminBackup, ctx, { method: 'GET', headers: { authorization: 'Bearer wrong' }, query: {}, body: undefined });
    assert.equal(badBearer.status, 401);
  } finally {
    if (prevCron === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = prevCron;
  }
  const put = await call(adminBackup, ctx, { method: 'PUT', headers: {}, query: {}, body: {} });
  assert.equal(put.status, 405);
});

test('admin backup: health-admin authedReq helper still works', async () => {
  const { ctx, cookie } = await authedCtx();
  const res = await call(adminBackup, ctx, authedReq(cookie, { method: 'POST', body: {} }));
  assert.equal(res.status, 403, 'a signed-in non-owner is forbidden');
});
