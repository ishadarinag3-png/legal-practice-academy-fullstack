import test from 'node:test';
import assert from 'node:assert/strict';
import { call, makeCtx, createVerifiedUser, verifyUserEmail, signinAs, authedCtx, authedReq, tokenFromMail, sessionCookieFrom } from './helpers/flow.mjs';
import { handle as signup } from '../api/auth/signup.js';
import { handle as signin } from '../api/auth/signin.js';
import { handle as signout } from '../api/auth/signout.js';
import { handle as me } from '../api/auth/me.js';
import { handle as forgotPassword } from '../api/auth/forgot-password.js';
import { handle as resetPassword } from '../api/auth/reset-password.js';
import { handle as completeSetup } from '../api/auth/complete-setup.js';
import { handle as verifyEmailHandle } from '../api/auth/verify-email.js';
import { handle as entitlements } from '../api/me/entitlements.js';

const PASSWORD = 'correct horse battery staple';

test('signup: creates a user, sends a verification email, returns 201', async () => {
  const { ctx, sent } = makeCtx();
  const res = await call(signup, ctx, { method: 'POST', headers: {}, query: {}, body: { email: 'student@example.com', password: PASSWORD, displayName: 'Test' } });
  assert.equal(res.status, 201);
  assert.equal(res.body.user.email, 'student@example.com');
  assert.equal(res.body.user.role, 'user');
  assert.equal(res.body.user.emailVerified, false);
  assert.equal(res.body.emailSent, true);
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /verify-email\?token=[0-9a-f]{64}/);
});

test('signup: duplicate email returns 409 with the generic message', async () => {
  const { ctx } = makeCtx();
  await createVerifiedUser(ctx, { password: PASSWORD });
  const res = await call(signup, ctx, { method: 'POST', headers: {}, query: {}, body: { email: 'student@example.com', password: PASSWORD } });
  assert.equal(res.status, 409);
  assert.match(res.body.message, /already exists/);
});

test('signup: bad input returns 400 (short password, bad email)', async () => {
  const { ctx } = makeCtx();
  const bad = await call(signup, ctx, { method: 'POST', headers: {}, query: {}, body: { email: 'bad', password: 'x' } });
  assert.equal(bad.status, 400);
});

test('signup: a client-supplied role is rejected, never stored', async () => {
  const { ctx, db } = makeCtx();
  const res = await call(signup, ctx, { method: 'POST', headers: {}, query: {}, body: { email: 'x@example.com', password: PASSWORD, role: 'owner' } });
  assert.equal(res.status, 400);
  assert.equal(db.tables.users.length, 0);
});

test('verify-email: the mailed token verifies the address; reuse fails', async () => {
  const { ctx, sent } = makeCtx();
  await createVerifiedUser(ctx, { password: PASSWORD });
  const first = await verifyUserEmail(ctx, sent);
  assert.equal(first.status, 200);
  assert.equal(first.body.verified, true);
  const token = tokenFromMail(sent, 'verify-email');
  const again = await call(verifyEmailHandle, ctx, { method: 'GET', headers: {}, query: { token }, body: undefined });
  assert.equal(again.status, 400);
});

test('signin: happy path sets an HttpOnly SameSite=Lax session cookie', async () => {
  const { ctx, sent } = makeCtx();
  await createVerifiedUser(ctx, { password: PASSWORD });
  await verifyUserEmail(ctx, sent);
  const { res } = await signinAs(ctx, { email: 'student@example.com', password: PASSWORD });
  assert.equal(res.status, 200);
  assert.equal(res.body.user.emailVerified, true);
  assert.match(res.headers['set-cookie'], /^lpa_session=[0-9a-f]{64}; HttpOnly; Path=\/; SameSite=Lax; Max-Age=2592000/);
  assert.deepEqual(res.body.unlocked, []);
});

test('signin: wrong password returns 401 with the generic message', async () => {
  const { ctx } = makeCtx();
  await createVerifiedUser(ctx, { password: PASSWORD });
  const res = await call(signin, ctx, { method: 'POST', headers: {}, query: {}, body: { email: 'student@example.com', password: 'wrong-password' } });
  assert.equal(res.status, 401);
  assert.equal(res.body.message, 'Email or password is incorrect.');
});

test('signin: unknown email returns the SAME 401 (no account enumeration)', async () => {
  const { ctx } = makeCtx();
  const res = await call(signin, ctx, { method: 'POST', headers: {}, query: {}, body: { email: 'nobody@example.com', password: 'whatever-password' } });
  assert.equal(res.status, 401);
  assert.equal(res.body.message, 'Email or password is incorrect.');
});

test('signin: 5 failed sign-ins lock the account (6th attempt is 423)', async () => {
  const { ctx } = makeCtx();
  await createVerifiedUser(ctx, { password: PASSWORD });
  for (let i = 0; i < 5; i += 1) {
    const r = await call(signin, ctx, { method: 'POST', headers: {}, query: {}, body: { email: 'student@example.com', password: 'wrong-password' } });
    assert.equal(r.status, 401);
  }
  const locked = await call(signin, ctx, { method: 'POST', headers: {}, query: {}, body: { email: 'student@example.com', password: PASSWORD } });
  assert.equal(locked.status, 423);
  assert.match(locked.body.message, /locked/);
});

test('signin: a successful sign-in clears past failures', async () => {
  const { ctx } = makeCtx();
  await createVerifiedUser(ctx, { password: PASSWORD });
  for (let i = 0; i < 4; i += 1) {
    await call(signin, ctx, { method: 'POST', headers: {}, query: {}, body: { email: 'student@example.com', password: 'wrong-password' } });
  }
  const good = await signinAs(ctx, { email: 'student@example.com', password: PASSWORD });
  assert.equal(good.res.status, 200);
  // 4 more failures must NOT lock the account, because the success cleared them.
  for (let i = 0; i < 4; i += 1) {
    const r = await call(signin, ctx, { method: 'POST', headers: {}, query: {}, body: { email: 'student@example.com', password: 'wrong-password' } });
    assert.equal(r.status, 401);
  }
});

test('me: returns the user with a valid session, 401 without one', async () => {
  const { ctx, cookie } = await authedCtx();
  const good = await call(me, ctx, authedReq(cookie));
  assert.equal(good.status, 200);
  assert.equal(good.body.user.email, 'student@example.com');
  const anon = await call(me, ctx, { method: 'GET', headers: {}, query: {}, body: undefined });
  assert.equal(anon.status, 401);
});

test('signout: the session cookie stops working after sign-out (instant revocation)', async () => {
  const { ctx, cookie } = await authedCtx();
  const out = await call(signout, ctx, { method: 'POST', headers: { cookie }, query: {}, body: {} });
  assert.equal(out.status, 200);
  assert.match(out.headers['set-cookie'], /Max-Age=0/);
  const after = await call(me, ctx, authedReq(cookie));
  assert.equal(after.status, 401);
});

test('signout everywhere: deletes all sessions for the user', async () => {
  const { ctx, cookie } = await authedCtx();
  const second = await signinAs(ctx, { email: 'student@example.com', password: PASSWORD });
  assert.equal(second.res.status, 200);
  const out = await call(signout, ctx, { method: 'POST', headers: { cookie }, query: {}, body: { everywhere: true } });
  assert.equal(out.status, 200);
  assert.equal((await call(me, ctx, authedReq(cookie))).status, 401);
  assert.equal((await call(me, ctx, authedReq(second.cookie))).status, 401);
});

test('forgot-password: always answers the same way, registered or not', async () => {
  const { ctx, sent } = makeCtx();
  await createVerifiedUser(ctx, { password: PASSWORD });
  const known = await call(forgotPassword, ctx, { method: 'POST', headers: {}, query: {}, body: { email: 'student@example.com' } });
  const unknown = await call(forgotPassword, ctx, { method: 'POST', headers: {}, query: {}, body: { email: 'ghost@example.com' } });
  assert.equal(known.status, 200);
  assert.equal(unknown.status, 200);
  assert.equal(known.body.message, unknown.body.message);
  const resetMails = sent.filter((m) => m.text && m.text.includes('reset-password'));
  assert.equal(resetMails.length, 1, 'exactly one reset email: to the registered address only');
  assert.match(resetMails[0].text, /reset-password\?token=[0-9a-f]{64}/);
});

test('reset-password: token resets the password, kills old sessions, cannot be reused', async () => {
  const { ctx, sent, cookie } = await authedCtx();
  await call(forgotPassword, ctx, { method: 'POST', headers: {}, query: {}, body: { email: 'student@example.com' } });
  const token = tokenFromMail(sent, 'reset-password');
  assert.ok(token);
  const res = await call(resetPassword, ctx, { method: 'POST', headers: {}, query: {}, body: { token, password: 'brand new passphrase here' } });
  assert.equal(res.status, 200);
  // Old session is dead.
  assert.equal((await call(me, ctx, authedReq(cookie))).status, 401);
  // New password works; old one does not.
  assert.equal((await signinAs(ctx, { email: 'student@example.com', password: 'brand new passphrase here' })).res.status, 200);
  assert.equal((await call(signin, ctx, { method: 'POST', headers: {}, query: {}, body: { email: 'student@example.com', password: PASSWORD } })).status, 401);
  // Token reuse fails.
  const reuse = await call(resetPassword, ctx, { method: 'POST', headers: {}, query: {}, body: { token, password: 'another new passphrase' } });
  assert.equal(reuse.status, 400);
});

test('reset-password: an unknown token returns 400', async () => {
  const { ctx } = makeCtx();
  const res = await call(resetPassword, ctx, { method: 'POST', headers: {}, query: {}, body: { token: '0'.repeat(64), password: 'brand new passphrase here' } });
  assert.equal(res.status, 400);
});

test('complete-setup: owner setup token sets the owner password once', async () => {
  const { ctx, db } = makeCtx();
  const owner = db.seed('users', { email: 'owner@example.com', password_hash: null, display_name: 'Owner', role: 'owner', email_verified_at: null });
  const { createToken } = await import('../api/_lib/tokens.js');
  const token = await createToken(db, owner.id, 'setup', new Date('2026-12-09T12:00:00.000Z'));
  const res = await call(completeSetup, ctx, { method: 'POST', headers: {}, query: {}, body: { token, password: 'owner secret phrase here' } });
  assert.equal(res.status, 200);
  const again = await call(completeSetup, ctx, { method: 'POST', headers: {}, query: {}, body: { token, password: 'owner secret phrase here' } });
  assert.equal(again.status, 400);
  const login = await signinAs(ctx, { email: 'owner@example.com', password: 'owner secret phrase here' });
  assert.equal(login.res.status, 200);
  assert.equal(login.res.body.user.role, 'owner');
});

test('entitlements: empty for a new user, 401 when not signed in', async () => {
  const { ctx, cookie } = await authedCtx();
  const res = await call(entitlements, ctx, authedReq(cookie));
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.unlocked, []);
  assert.equal(res.body.emailVerified, true);
  const anon = await call(entitlements, ctx, { method: 'GET', headers: {}, query: {}, body: undefined });
  assert.equal(anon.status, 401);
});
