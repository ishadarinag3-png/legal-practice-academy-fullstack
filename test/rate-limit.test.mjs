import test from 'node:test';
import assert from 'node:assert/strict';
import { createFakeDb } from './helpers/fake-db.mjs';
import { checkRateLimit, checkUserRateLimit, checkPublicContentRateLimit } from '../api/_lib/rate-limit.js';

test('rate limit: requests under the limit pass, the one over it gets 429', async () => {
  const db = createFakeDb();
  await checkRateLimit(db, 'ip:1.2.3.4:test', 3);
  await checkRateLimit(db, 'ip:1.2.3.4:test', 3);
  await checkRateLimit(db, 'ip:1.2.3.4:test', 3);
  await assert.rejects(checkRateLimit(db, 'ip:1.2.3.4:test', 3), (err) => {
    assert.equal(err.status, 429);
    assert.equal(err.code, 'rate_limited');
    assert.ok(err.retryAfter >= 1 && err.retryAfter <= 60);
    return true;
  });
});

test('rate limit: different keys have independent counters', async () => {
  const db = createFakeDb();
  await checkRateLimit(db, 'ip:1.1.1.1:x', 1);
  await assert.rejects(checkRateLimit(db, 'ip:1.1.1.1:x', 1), (e) => e.status === 429);
  await checkRateLimit(db, 'ip:2.2.2.2:x', 1); // another IP is unaffected
});

test('rate limit: per-user helper allows 100/minute', async () => {
  const db = createFakeDb();
  for (let i = 0; i < 100; i += 1) await checkUserRateLimit(db, 'user-1');
  await assert.rejects(checkUserRateLimit(db, 'user-1'), (e) => e.status === 429);
  await checkUserRateLimit(db, 'user-2'); // another user is unaffected
});

test('rate limit: public content helper allows 60/minute per IP', async () => {
  const db = createFakeDb();
  for (let i = 0; i < 60; i += 1) await checkPublicContentRateLimit(db, '9.9.9.9');
  await assert.rejects(checkPublicContentRateLimit(db, '9.9.9.9'), (e) => e.status === 429);
});
