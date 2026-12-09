import test from 'node:test';
import assert from 'node:assert/strict';
import { call, authedCtx, makeCtx } from './helpers/flow.mjs';
import { hasUnlock, listUnlocks } from '../api/_lib/auth.js';
import { handle as entitlements } from '../api/me/entitlements.js';

// Merged tree (review §2 C-3): Phase 1's entitlements handler stands —
// it returns { unlocked, emailVerified }. The unlock is a DATABASE fact
// (unlocks row), never a browser claim and never a localStorage flag,
// so it follows the user across sign-ins and devices.

async function seeded({ unlocked = false, revoked = false } = {}) {
  const { ctx, db, cookie, user } = await authedCtx();
  const product = db.seed('products', { slug: 'all-phases-2-20', name: 'All Phases 2–20', price_paise: 99900, currency: 'INR', description: '', active: true });
  if (unlocked) {
    db.seed('unlocks', {
      user_id: user.id, product_id: product.id, order_id: null, granted_by: 'payment',
      revoked_at: revoked ? new Date().toISOString() : null, revoked_reason: revoked ? 'refund' : null,
    });
  }
  return { ctx, db, cookie, user, product };
}

test('hasUnlock is true only with a live (non-revoked) unlock row', async () => {
  const { db, user } = await seeded({ unlocked: true });
  assert.equal(await hasUnlock(db, user.id, 'all-phases-2-20'), true);
  assert.equal(await hasUnlock(db, user.id, 'some-other-product'), false);
  assert.equal(await hasUnlock(db, 'user-nobody', 'all-phases-2-20'), false);

  const revoked = await seeded({ unlocked: true, revoked: true });
  assert.equal(await hasUnlock(revoked.db, revoked.user.id, 'all-phases-2-20'), false);

  const none = await seeded({ unlocked: false });
  assert.equal(await hasUnlock(none.db, none.user.id, 'all-phases-2-20'), false);
});

test('listUnlocks returns the product slugs a user has unlocked', async () => {
  const { db, user } = await seeded({ unlocked: true });
  assert.deepEqual(await listUnlocks(db, user.id), ['all-phases-2-20']);
  const { db: db2, user: u2 } = await seeded({ unlocked: false });
  assert.deepEqual(await listUnlocks(db2, u2.id), []);
});

test('GET /api/me/entitlements returns the unlock list and emailVerified for a signed-in user', async () => {
  const { ctx, cookie } = await seeded({ unlocked: true });
  const res = await call(entitlements, ctx, { method: 'GET', headers: { cookie }, query: {}, body: undefined });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.unlocked, ['all-phases-2-20']);
  assert.equal(res.body.emailVerified, true);
});

test('GET /api/me/entitlements returns an empty list when nothing is unlocked', async () => {
  const { ctx, cookie } = await seeded({ unlocked: false });
  const res = await call(entitlements, ctx, { method: 'GET', headers: { cookie }, query: {}, body: undefined });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.unlocked, []);
  assert.equal(res.body.emailVerified, true);
});

test('GET /api/me/entitlements requires a session (401)', async () => {
  const { ctx } = makeCtx();
  const res = await call(entitlements, ctx, { method: 'GET', headers: {}, query: {}, body: undefined });
  assert.equal(res.status, 401);
});
