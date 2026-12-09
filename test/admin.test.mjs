// admin.test.mjs — Phase 3 Worker A: Admin GUI API.
// Test-driven: these tests were written BEFORE the endpoints.
// Every test runs against the in-memory FakeDb (no database, no env vars).
// Auth shape: seeded users + real createSession tokens (see
// test/health-admin.test.mjs for the same pattern).

import test from 'node:test';
import assert from 'node:assert/strict';
import { makeCtx, call } from './helpers/flow.mjs';
import { createSession } from '../api/_lib/auth.js';
import { handle as listUsers } from '../api/admin/users.js';
import { handle as getUser } from '../api/admin/users/[id].js';
import { handle as changeRole } from '../api/admin/users/[id]/role.js';
import { handle as grantEntitlement } from '../api/admin/entitlements/grant.js';
import { handle as revokeEntitlement } from '../api/admin/entitlements/revoke.js';
import { handle as listPayments } from '../api/admin/payments.js';
import { handle as products } from '../api/admin/products.js';
import { handle as contentOverview } from '../api/admin/content.js';
import { handle as listAudit } from '../api/admin/audit.js';

const PRODUCT = { slug: 'all-phases-2-20', name: 'All Phases 2–20', price_paise: 99900, currency: 'INR', description: '', active: true };

async function seedUserWithSession(db, { email, role = 'user' }) {
  const user = db.seed('users', {
    email, password_hash: 'x', display_name: email.split('@')[0],
    role, email_verified_at: new Date().toISOString(),
  });
  const { token } = await createSession(db, user.id, {});
  return { user, cookie: `lpa_session=${token}` };
}

// Fresh ctx with product + one owner, one admin, one learner.
async function setup() {
  const { ctx, db } = makeCtx();
  db.seed('products', { ...PRODUCT });
  const owner = await seedUserWithSession(db, { email: 'owner@example.com', role: 'owner' });
  const admin = await seedUserWithSession(db, { email: 'admin@example.com', role: 'admin' });
  const learner = await seedUserWithSession(db, { email: 'learner@example.com', role: 'user' });
  return { ctx, db, owner, admin, learner };
}

function req(cookie, extra = {}) {
  return { method: 'GET', headers: cookie ? { cookie } : {}, query: {}, body: undefined, params: {}, ...extra };
}

function auditCount(db, action) {
  return db.tables.audit_log.filter((r) => !action || r.action === action).length;
}

// LockingFakeDb — a wrapper that models what Postgres `SELECT ... FOR UPDATE`
// buys: transaction() holds an in-memory mutex for its whole duration, so
// two overlapping transactions serialise. The plain FakeDb has no locking
// (its transaction() is only snapshot/restore), so a handler that reads a
// count and then updates outside a transaction lets both concurrent
// requests see the same count. A test using this wrapper therefore FAILS
// on a racy handler and PASSES once the check+update are atomic inside a
// locking transaction.
class LockingFakeDb {
  constructor(inner) {
    this.inner = inner;
    this.tables = inner.tables;
    this._mutex = Promise.resolve();
  }

  seed(...args) { return this.inner.seed(...args); }

  query(sql, params) { return this.inner.query(sql, params); }

  async transaction(fn) {
    const prev = this._mutex;
    let release;
    this._mutex = new Promise((r) => { release = r; });
    await prev;
    try {
      return await this.inner.transaction(fn);
    } finally {
      release();
    }
  }
}

// --- GET /api/admin/users ---------------------------------------------------

test('admin users list: anonymous gets 401', async () => {
  const { ctx } = await setup();
  const res = await call(listUsers, ctx, req(null));
  assert.equal(res.status, 401);
  assert.equal(res.body.error, 'unauthorized');
});

test('admin users list: signed-in learner gets 403', async () => {
  const { ctx, learner } = await setup();
  const res = await call(listUsers, ctx, req(learner.cookie));
  assert.equal(res.status, 403);
  assert.equal(res.body.error, 'insufficient_role');
});

test('admin users list: admin sees all users with entitlements summary', async () => {
  const { ctx, db, admin, learner } = await setup();
  const product = db.tables.products[0];
  db.seed('unlocks', { user_id: learner.user.id, product_id: product.id, order_id: null, granted_by: 'payment', granted_at: new Date().toISOString(), revoked_at: null, revoked_reason: null });
  const res = await call(listUsers, ctx, req(admin.cookie));
  assert.equal(res.status, 200);
  assert.equal(res.body.total, 3);
  assert.equal(res.body.page, 1);
  assert.equal(res.body.limit, 20);
  const found = res.body.users.find((u) => u.email === 'learner@example.com');
  assert.ok(found);
  assert.deepEqual(found.entitlements, ['all-phases-2-20']);
  assert.equal(found.role, 'user');
  assert.equal(found.emailVerified, true);
  const ownerRow = res.body.users.find((u) => u.email === 'owner@example.com');
  assert.deepEqual(ownerRow.entitlements, []);
});

test('admin users list: entitlements come from one bulk query, not one per user (N-P3-8)', async () => {
  const { ctx, db, admin, learner } = await setup();
  const product = db.tables.products[0];
  db.seed('unlocks', { user_id: learner.user.id, product_id: product.id, order_id: null, granted_by: 'payment', granted_at: new Date().toISOString(), revoked_at: null, revoked_reason: null });
  let unlockQueries = 0;
  const countingDb = {
    tables: db.tables,
    seed: (...a) => db.seed(...a),
    transaction: (fn) => db.transaction(fn),
    async query(sql, params) {
      if (String(sql).includes('FROM unlocks u JOIN products p')) unlockQueries += 1;
      return db.query(sql, params);
    },
  };
  ctx.db = countingDb;
  const res = await call(listUsers, ctx, req(admin.cookie));
  assert.equal(res.status, 200);
  assert.equal(res.body.total, 3);
  assert.equal(unlockQueries, 1, 'one bulk entitlements query for the whole page');
  assert.deepEqual(res.body.users.find((u) => u.email === 'learner@example.com').entitlements, ['all-phases-2-20']);
  assert.deepEqual(res.body.users.find((u) => u.email === 'owner@example.com').entitlements, []);
});

test('admin users list: search filters by email, pagination works, bad page is 400', async () => {
  const { ctx, admin } = await setup();
  const searched = await call(listUsers, ctx, req(admin.cookie, { query: { q: 'learner' } }));
  assert.equal(searched.status, 200);
  assert.equal(searched.body.total, 1);
  assert.equal(searched.body.users[0].email, 'learner@example.com');
  const page2 = await call(listUsers, ctx, req(admin.cookie, { query: { page: '2', limit: '2' } }));
  assert.equal(page2.status, 200);
  assert.equal(page2.body.total, 3);
  assert.equal(page2.body.users.length, 1);
  const bad = await call(listUsers, ctx, req(admin.cookie, { query: { page: '0' } }));
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error, 'validation_error');
  const badLimit = await call(listUsers, ctx, req(admin.cookie, { query: { limit: '500' } }));
  assert.equal(badLimit.status, 400);
});

// --- GET /api/admin/users/:id ----------------------------------------------

test('admin user detail: 401 anon, 403 learner, 404 unknown id, 400 bad id', async () => {
  const { ctx, admin, learner } = await setup();
  const anon = await call(getUser, ctx, req(null, { params: { id: learner.user.id } }));
  assert.equal(anon.status, 401);
  const denied = await call(getUser, ctx, req(learner.cookie, { params: { id: learner.user.id } }));
  assert.equal(denied.status, 403);
  const missing = await call(getUser, ctx, req(admin.cookie, { params: { id: '00000000-0000-0000-0000-000000000000' } }));
  assert.equal(missing.status, 404);
  const badId = await call(getUser, ctx, req(admin.cookie, { params: { id: 'not-a-uuid' } }));
  assert.equal(badId.status, 400);
  assert.equal(badId.body.error, 'validation_error');
});

test('admin user detail: shows entitlements, payments and progress summary', async () => {
  const { ctx, db, admin, learner } = await setup();
  const product = db.tables.products[0];
  const order = db.seed('orders', { user_id: learner.user.id, product_id: product.id, razorpay_order_id: 'order_test_1', amount_paise: 99900, currency: 'INR', status: 'paid', paid_at: new Date().toISOString() });
  db.seed('payments', { order_id: order.id, razorpay_payment_id: 'pay_test_1', amount_paise: 99900, method: 'upi', status: 'captured' });
  db.seed('unlocks', { user_id: learner.user.id, product_id: product.id, order_id: order.id, granted_by: 'payment', granted_at: new Date().toISOString(), revoked_at: null, revoked_reason: null });
  db.seed('progress', { user_id: learner.user.id, chapter_no: 1, completed: true, completed_at: new Date().toISOString() });
  db.seed('progress', { user_id: learner.user.id, chapter_no: 2, completed: true, completed_at: new Date().toISOString() });
  const res = await call(getUser, ctx, req(admin.cookie, { params: { id: learner.user.id } }));
  assert.equal(res.status, 200);
  assert.equal(res.body.user.email, 'learner@example.com');
  assert.equal(res.body.entitlements.length, 1);
  assert.equal(res.body.entitlements[0].slug, 'all-phases-2-20');
  assert.equal(res.body.payments.length, 1);
  assert.equal(res.body.payments[0].razorpay_payment_id, 'pay_test_1');
  assert.equal(res.body.payments[0].amount_paise, 99900);
  assert.deepEqual(res.body.progress.completedChapters, [1, 2]);
  assert.equal(res.body.progress.completedCount, 2);
});

// --- POST /api/admin/users/:id/role -----------------------------------------

test('admin role change: 401 anon, 403 learner, 403 admin (owner only)', async () => {
  const { ctx, admin, learner } = await setup();
  const body = { role: 'admin' };
  const anon = await call(changeRole, ctx, req(null, { method: 'POST', body, params: { id: learner.user.id } }));
  assert.equal(anon.status, 401);
  const denied = await call(changeRole, ctx, req(learner.cookie, { method: 'POST', body, params: { id: learner.user.id } }));
  assert.equal(denied.status, 403);
  const adminDenied = await call(changeRole, ctx, req(admin.cookie, { method: 'POST', body, params: { id: learner.user.id } }));
  assert.equal(adminDenied.status, 403);
  assert.equal(adminDenied.body.error, 'insufficient_role');
});

test('admin role change: bad role is 400, unknown user is 404, unknown field is 400', async () => {
  const { ctx, owner, learner } = await setup();
  const badRole = await call(changeRole, ctx, req(owner.cookie, { method: 'POST', body: { role: 'superuser' }, params: { id: learner.user.id } }));
  assert.equal(badRole.status, 400);
  assert.equal(badRole.body.error, 'validation_error');
  const missing = await call(changeRole, ctx, req(owner.cookie, { method: 'POST', body: { role: 'admin' }, params: { id: '00000000-0000-0000-0000-000000000000' } }));
  assert.equal(missing.status, 404);
  const extra = await call(changeRole, ctx, req(owner.cookie, { method: 'POST', body: { role: 'admin', is_admin: true }, params: { id: learner.user.id } }));
  assert.equal(extra.status, 400);
  assert.equal(extra.body.error, 'validation_error');
});

test('admin role change: owner cannot change their own role', async () => {
  const { ctx, db } = makeCtx();
  db.seed('products', { ...PRODUCT });
  const owner1 = await seedUserWithSession(db, { email: 'owner1@example.com', role: 'owner' });
  await seedUserWithSession(db, { email: 'owner2@example.com', role: 'owner' });
  // Two owners exist, so the last-owner guard does not fire; the
  // own-role rule is what refuses this.
  const res = await call(changeRole, ctx, req(owner1.cookie, { method: 'POST', body: { role: 'admin' }, params: { id: owner1.user.id } }));
  assert.equal(res.status, 403);
  assert.equal(res.body.error, 'cannot_change_own_role');
});

test('admin role change: cannot demote the last owner', async () => {
  const { ctx, db } = makeCtx();
  db.seed('products', { ...PRODUCT });
  const owner1 = await seedUserWithSession(db, { email: 'owner1@example.com', role: 'owner' });
  const owner2 = await seedUserWithSession(db, { email: 'owner2@example.com', role: 'owner' });
  // Two owners: demoting one is allowed (one owner remains).
  const ok = await call(changeRole, ctx, req(owner1.cookie, { method: 'POST', body: { role: 'admin' }, params: { id: owner2.user.id } }));
  assert.equal(ok.status, 200);
  assert.equal(ok.body.user.role, 'admin');
  assert.equal(auditCount(db, 'admin.role_changed'), 1);
  // Now owner1 is the ONLY owner. Demoting themself is refused by the
  // last-owner guard (checked before the own-role rule, because losing
  // the last owner is the more serious failure).
  const last = await call(changeRole, ctx, req(owner1.cookie, { method: 'POST', body: { role: 'admin' }, params: { id: owner1.user.id } }));
  assert.equal(last.status, 403);
  assert.equal(last.body.error, 'last_owner');
});

test('admin role change: two owners demoting each other concurrently leave at least one owner (B-P3-2)', async () => {
  const { ctx, db } = makeCtx();
  db.seed('products', { ...PRODUCT });
  const owner1 = await seedUserWithSession(db, { email: 'owner1@example.com', role: 'owner' });
  const owner2 = await seedUserWithSession(db, { email: 'owner2@example.com', role: 'owner' });
  // Swap in the locking wrapper BEFORE either request starts: with a racy
  // handler both requests read "2 owners" and both demotions land.
  ctx.db = new LockingFakeDb(db);
  const [r1, r2] = await Promise.all([
    call(changeRole, ctx, req(owner1.cookie, { method: 'POST', body: { role: 'admin' }, params: { id: owner2.user.id } })),
    call(changeRole, ctx, req(owner2.cookie, { method: 'POST', body: { role: 'admin' }, params: { id: owner1.user.id } })),
  ]);
  assert.deepEqual([r1.status, r2.status].sort(), [200, 403]);
  const refused = r1.status === 403 ? r1 : r2;
  assert.equal(refused.body.error, 'last_owner');
  assert.equal(db.tables.users.filter((u) => u.role === 'owner').length, 1);
});

test('admin role change: a no-op role change returns the user unchanged with no audit row (N-P3-4)', async () => {
  const { ctx, db, owner, learner } = await setup();
  const before = auditCount(db, 'admin.role_changed');
  const res = await call(changeRole, ctx, req(owner.cookie, { method: 'POST', body: { role: 'user' }, params: { id: learner.user.id } }));
  assert.equal(res.status, 200);
  assert.equal(res.body.user.role, 'user');
  assert.equal(res.body.user.email, 'learner@example.com');
  assert.equal(auditCount(db, 'admin.role_changed'), before, 'a no-op change must not be audited as a change');
  assert.equal(db.tables.users.find((u) => u.id === learner.user.id).role, 'user');
});

test('admin role change: happy path promotes a learner and writes an audit row', async () => {
  const { ctx, db, owner, learner } = await setup();
  const before = auditCount(db, 'admin.role_changed');
  const res = await call(changeRole, ctx, req(owner.cookie, { method: 'POST', body: { role: 'admin' }, params: { id: learner.user.id } }));
  assert.equal(res.status, 200);
  assert.equal(res.body.user.email, 'learner@example.com');
  assert.equal(res.body.user.role, 'admin');
  assert.equal(auditCount(db, 'admin.role_changed'), before + 1);
  const entry = db.tables.audit_log.find((r) => r.action === 'admin.role_changed');
  assert.equal(entry.actor_user_id, owner.user.id);
  assert.equal(entry.target_id, learner.user.id);
  assert.equal(entry.detail.from, 'user');
  assert.equal(entry.detail.to, 'admin');
});

// --- POST /api/admin/entitlements/grant & revoke -----------------------------

test('admin grant: 401 anon, 403 learner, 404 unknown user, 400 bad body', async () => {
  const { ctx, admin, learner } = await setup();
  const anon = await call(grantEntitlement, ctx, req(null, { method: 'POST', body: { userId: learner.user.id } }));
  assert.equal(anon.status, 401);
  const denied = await call(grantEntitlement, ctx, req(learner.cookie, { method: 'POST', body: { userId: learner.user.id } }));
  assert.equal(denied.status, 403);
  const missing = await call(grantEntitlement, ctx, req(admin.cookie, { method: 'POST', body: { userId: '00000000-0000-0000-0000-000000000000' } }));
  assert.equal(missing.status, 404);
  const bad = await call(grantEntitlement, ctx, req(admin.cookie, { method: 'POST', body: { userId: 'nope' } }));
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error, 'validation_error');
});

test('admin grant: happy path grants, is audited, and a repeat grant is 409', async () => {
  const { ctx, db, admin, learner } = await setup();
  const res = await call(grantEntitlement, ctx, req(admin.cookie, { method: 'POST', body: { userId: learner.user.id } }));
  assert.equal(res.status, 200);
  assert.equal(res.body.granted, true);
  assert.equal(res.body.product, 'all-phases-2-20');
  const rows = db.tables.unlocks.filter((u) => u.user_id === learner.user.id && !u.revoked_at);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].granted_by, 'admin');
  assert.equal(auditCount(db, 'admin.entitlement_granted'), 1);
  const again = await call(grantEntitlement, ctx, req(admin.cookie, { method: 'POST', body: { userId: learner.user.id } }));
  assert.equal(again.status, 409);
  assert.equal(again.body.error, 'already_unlocked');
});

test('admin revoke: 404 with no active unlock; happy path revokes, keeps payments, is audited', async () => {
  const { ctx, db, admin, learner } = await setup();
  const product = db.tables.products[0];
  const none = await call(revokeEntitlement, ctx, req(admin.cookie, { method: 'POST', body: { userId: learner.user.id } }));
  assert.equal(none.status, 404);
  // Grant first (via a payment-backed unlock, so a payment row exists).
  const order = db.seed('orders', { user_id: learner.user.id, product_id: product.id, razorpay_order_id: 'order_test_9', amount_paise: 99900, currency: 'INR', status: 'paid', paid_at: new Date().toISOString() });
  const payment = db.seed('payments', { order_id: order.id, razorpay_payment_id: 'pay_test_9', amount_paise: 99900, method: 'upi', status: 'captured' });
  db.seed('unlocks', { user_id: learner.user.id, product_id: product.id, order_id: order.id, granted_by: 'payment', granted_at: new Date().toISOString(), revoked_at: null, revoked_reason: null });
  const res = await call(revokeEntitlement, ctx, req(admin.cookie, { method: 'POST', body: { userId: learner.user.id, reason: 'Refund requested by learner.' } }));
  assert.equal(res.status, 200);
  assert.equal(res.body.revoked, true);
  const unlock = db.tables.unlocks.find((u) => u.user_id === learner.user.id);
  assert.ok(unlock.revoked_at);
  assert.equal(unlock.revoked_reason, 'Refund requested by learner.');
  // The payment record stays on record — only the entitlement changed.
  const kept = db.tables.payments.find((p) => p.id === payment.id);
  assert.ok(kept);
  assert.equal(kept.status, 'captured');
  assert.equal(kept.amount_paise, 99900);
  assert.equal(auditCount(db, 'admin.entitlement_revoked'), 1);
  // Grant again after a revoke works (new active unlock).
  const regrant = await call(grantEntitlement, ctx, req(admin.cookie, { method: 'POST', body: { userId: learner.user.id } }));
  assert.equal(regrant.status, 200);
  assert.equal(db.tables.unlocks.filter((u) => u.user_id === learner.user.id && !u.revoked_at).length, 1);
});

// --- GET /api/admin/payments -------------------------------------------------

test('admin payments: 401 anon, 403 learner, 200 with user email; status filter; bad status 400', async () => {
  const { ctx, db, admin, learner } = await setup();
  const product = db.tables.products[0];
  const order = db.seed('orders', { user_id: learner.user.id, product_id: product.id, razorpay_order_id: 'order_test_2', amount_paise: 99900, currency: 'INR', status: 'paid', paid_at: new Date().toISOString() });
  db.seed('payments', { order_id: order.id, razorpay_payment_id: 'pay_test_2', amount_paise: 99900, method: 'upi', status: 'captured' });
  const anon = await call(listPayments, ctx, req(null));
  assert.equal(anon.status, 401);
  const denied = await call(listPayments, ctx, req(learner.cookie));
  assert.equal(denied.status, 403);
  const res = await call(listPayments, ctx, req(admin.cookie));
  assert.equal(res.status, 200);
  assert.equal(res.body.total, 1);
  assert.equal(res.body.payments[0].email, 'learner@example.com');
  assert.equal(res.body.payments[0].amount_paise, 99900);
  assert.equal(res.body.payments[0].razorpay_payment_id, 'pay_test_2');
  const filtered = await call(listPayments, ctx, req(admin.cookie, { query: { status: 'refunded' } }));
  assert.equal(filtered.body.total, 0);
  const bad = await call(listPayments, ctx, req(admin.cookie, { query: { status: 'bogus' } }));
  assert.equal(bad.status, 400);
});

// --- GET / PUT /api/admin/products -------------------------------------------

test('admin products GET: 401 anon, 403 learner, 200 shows the ₹999 price', async () => {
  const { ctx, admin, learner } = await setup();
  assert.equal((await call(products, ctx, req(null))).status, 401);
  assert.equal((await call(products, ctx, req(learner.cookie))).status, 403);
  const res = await call(products, ctx, req(admin.cookie));
  assert.equal(res.status, 200);
  assert.equal(res.body.products.length, 1);
  assert.equal(res.body.products[0].slug, 'all-phases-2-20');
  assert.equal(res.body.products[0].price_paise, 99900);
});

test('admin products PUT: owner only; bad amounts are 400; happy path changes price and audits', async () => {
  const { ctx, db, owner, admin, learner } = await setup();
  const body = { pricePaise: 149900 };
  const deniedLearner = await call(products, ctx, req(learner.cookie, { method: 'PUT', body }));
  assert.equal(deniedLearner.status, 403);
  const deniedAdmin = await call(products, ctx, req(admin.cookie, { method: 'PUT', body }));
  assert.equal(deniedAdmin.status, 403);
  assert.equal(deniedAdmin.body.error, 'insufficient_role');
  for (const bad of [{ pricePaise: 0 }, { pricePaise: -5 }, { pricePaise: 999.5 }, { pricePaise: '99900' }, {}]) {
    const res = await call(products, ctx, req(owner.cookie, { method: 'PUT', body: bad }));
    assert.equal(res.status, 400, `expected 400 for ${JSON.stringify(bad)}`);
    assert.equal(res.body.error, 'validation_error');
  }
  const noProduct = await call(products, ctx, req(owner.cookie, { method: 'PUT', body: { pricePaise: 99900, slug: 'no-such-product' } }));
  assert.equal(noProduct.status, 404);
  assert.equal(noProduct.body.error, 'not_found');
  const res = await call(products, ctx, req(owner.cookie, { method: 'PUT', body }));
  assert.equal(res.status, 200);
  assert.equal(res.body.product.price_paise, 149900);
  assert.equal(db.tables.products[0].price_paise, 149900);
  const entry = db.tables.audit_log.find((r) => r.action === 'admin.price_changed');
  assert.ok(entry);
  assert.equal(entry.detail.from_paise, 99900);
  assert.equal(entry.detail.to_paise, 149900);
});

test('admin products PUT: a product row that vanishes between read and write is 404, not 500 (N-P3-5)', async () => {
  const { ctx, db, owner } = await setup();
  // Wrapper: getProduct still finds the product, but the UPDATE returns
  // no rows (the row vanished between the read and the write).
  const vanishingDb = {
    tables: db.tables,
    seed: (...a) => db.seed(...a),
    transaction: (fn) => db.transaction(fn),
    async query(sql, params) {
      const res = await db.query(sql, params);
      if (String(sql).startsWith('UPDATE products SET price_paise')) return { rows: [], rowCount: 0 };
      return res;
    },
  };
  ctx.db = vanishingDb;
  const res = await call(products, ctx, req(owner.cookie, { method: 'PUT', body: { pricePaise: 149900 } }));
  assert.equal(res.status, 404);
  assert.equal(res.body.error, 'not_found');
  assert.equal(auditCount(db, 'admin.price_changed'), 0, 'a failed price change must not be audited');
});

test('admin products PUT: a price change never alters past payments or orders', async () => {
  const { ctx, db, owner, learner } = await setup();
  const product = db.tables.products[0];
  const order = db.seed('orders', { user_id: learner.user.id, product_id: product.id, razorpay_order_id: 'order_test_3', amount_paise: 99900, currency: 'INR', status: 'paid', paid_at: new Date().toISOString() });
  const payment = db.seed('payments', { order_id: order.id, razorpay_payment_id: 'pay_test_3', amount_paise: 99900, method: 'upi', status: 'captured' });
  const res = await call(products, ctx, req(owner.cookie, { method: 'PUT', body: { pricePaise: 49900 } }));
  assert.equal(res.status, 200);
  assert.equal(db.tables.orders.find((o) => o.id === order.id).amount_paise, 99900);
  assert.equal(db.tables.payments.find((p) => p.id === payment.id).amount_paise, 99900);
});

// --- GET /api/admin/content ---------------------------------------------------

test('admin content: 401 anon, 403 learner, 200 overview with honest counts (read-only)', async () => {
  const { ctx, db, admin, learner } = await setup();
  db.seed('chapters', { chapter_no: 1, phase_no: 1, title: 'Nature and Scope of Civil Law', status: 'live', section_count: 26, mcq_count: 20, word_count: 12345, content_html: null, content_sha256: null });
  db.seed('chapters', { chapter_no: 21, phase_no: 3, title: 'Chapter 21', status: 'live', section_count: 25, mcq_count: 10, word_count: 5000, content_html: '<p>x</p>', content_sha256: 'abc' });
  db.seed('chapters', { chapter_no: 41, phase_no: 5, title: 'Section 9 CPC — jurisdiction of Civil Courts', status: 'not-available', section_count: 0, mcq_count: 0, word_count: 0, content_html: null, content_sha256: null });
  assert.equal((await call(contentOverview, ctx, req(null))).status, 401);
  assert.equal((await call(contentOverview, ctx, req(learner.cookie))).status, 403);
  const res = await call(contentOverview, ctx, req(admin.cookie));
  assert.equal(res.status, 200);
  assert.equal(res.body.totals.chapters, 200);
  assert.equal(res.body.totals.free, 20);
  assert.equal(res.body.totals.locked, 20);
  assert.equal(res.body.totals.notAvailable, 160);
  assert.equal(res.body.phases.length, 20);
  assert.equal(res.body.phases[0].phase_no, 1);
  assert.equal(res.body.phases[0].free, 10);
  const post = await call(contentOverview, ctx, req(admin.cookie, { method: 'POST', body: {} }));
  assert.equal(post.status, 405);
});

// --- GET /api/admin/audit -----------------------------------------------------

test('admin audit: 401 anon, 403 learner, lists entries with action/actor filters', async () => {
  const { ctx, db, owner, admin, learner } = await setup();
  // Produce two audit entries via real admin actions. Note the learner is
  // promoted to admin by the first action, so the 403 check below uses a
  // second learner who stays an ordinary user.
  await call(changeRole, ctx, req(owner.cookie, { method: 'POST', body: { role: 'admin' }, params: { id: learner.user.id } }));
  await call(grantEntitlement, ctx, req(admin.cookie, { method: 'POST', body: { userId: learner.user.id } }));
  const bystander = await seedUserWithSession(db, { email: 'bystander@example.com', role: 'user' });
  assert.equal((await call(listAudit, ctx, req(null))).status, 401);
  assert.equal((await call(listAudit, ctx, req(bystander.cookie))).status, 403);
  const res = await call(listAudit, ctx, req(admin.cookie));
  assert.equal(res.status, 200);
  assert.equal(res.body.total, 2);
  assert.equal(res.body.entries.length, 2);
  assert.ok(res.body.entries[0].action);
  assert.ok(res.body.entries[0].created_at);
  const byAction = await call(listAudit, ctx, req(admin.cookie, { query: { action: 'admin.role_changed' } }));
  assert.equal(byAction.body.total, 1);
  assert.equal(byAction.body.entries[0].action, 'admin.role_changed');
  const byActor = await call(listAudit, ctx, req(admin.cookie, { query: { actor: admin.user.id } }));
  assert.equal(byActor.body.total, 1);
  assert.equal(byActor.body.entries[0].actor_user_id, admin.user.id);
  const badActor = await call(listAudit, ctx, req(admin.cookie, { query: { actor: 'nope' } }));
  assert.equal(badActor.status, 400);
});

test('admin audit: every mutating admin action writes an audit row', async () => {
  const { ctx, db, owner, admin, learner } = await setup();
  await call(changeRole, ctx, req(owner.cookie, { method: 'POST', body: { role: 'admin' }, params: { id: learner.user.id } }));
  await call(grantEntitlement, ctx, req(admin.cookie, { method: 'POST', body: { userId: learner.user.id } }));
  await call(revokeEntitlement, ctx, req(admin.cookie, { method: 'POST', body: { userId: learner.user.id } }));
  await call(products, ctx, req(owner.cookie, { method: 'PUT', body: { pricePaise: 89900 } }));
  const actions = db.tables.audit_log.map((r) => r.action).sort();
  assert.deepEqual(actions, [
    'admin.entitlement_granted',
    'admin.entitlement_revoked',
    'admin.price_changed',
    'admin.role_changed',
  ]);
  for (const entry of db.tables.audit_log) {
    assert.ok(entry.actor_user_id, 'every audit row names its actor');
    assert.ok(entry.created_at);
  }
});
