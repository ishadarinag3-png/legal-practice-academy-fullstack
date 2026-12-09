import test from 'node:test';
import assert from 'node:assert/strict';
import { call, makeCtx, createVerifiedUser } from './helpers/flow.mjs';
import { handle as signup } from '../api/auth/signup.js';
import { handle as signin } from '../api/auth/signin.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PASSWORD = 'correct horse battery staple';

test('security: a foreign Origin on a state-changing endpoint is rejected', async () => {
  const { ctx } = makeCtx();
  ctx.config.appUrl = 'https://legal-practice-academy-preview.vercel.app';
  const res = await call(signup, ctx, {
    method: 'POST',
    headers: { origin: 'https://evil.example.com' },
    query: {},
    body: { email: 'x@example.com', password: PASSWORD },
  });
  assert.equal(res.status, 403);
  assert.equal(res.body.error, 'bad_origin');
});

test('security: the same-origin request passes the Origin check', async () => {
  const { ctx } = makeCtx();
  ctx.config.appUrl = 'https://legal-practice-academy-preview.vercel.app';
  const res = await call(signup, ctx, {
    method: 'POST',
    headers: { origin: 'https://legal-practice-academy-preview.vercel.app' },
    query: {},
    body: { email: 'x@example.com', password: PASSWORD },
  });
  assert.equal(res.status, 201);
});

test('security: SQL injection in the email field matches no user (parameterised queries)', async () => {
  const { ctx } = makeCtx();
  await createVerifiedUser(ctx, { password: PASSWORD });
  const res = await call(signin, ctx, {
    method: 'POST', headers: {}, query: {},
    body: { email: "' OR '1'='1", password: PASSWORD },
  });
  assert.equal(res.status, 400, 'the injection string is not a valid email, so zod rejects it first');
  const res2 = await call(signin, ctx, {
    method: 'POST', headers: {}, query: {},
    body: { email: 'student@example.com', password: "' OR '1'='1" },
  });
  assert.equal(res2.status, 401, 'injection in the password field verifies against no hash');
});

test('security: no secret values in code, config or tests (names only)', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const suspect = [/rzp_(test|live)_[A-Za-z0-9]{6,}/, /sk-[A-Za-z0-9]{10,}/, /re_[A-Za-z0-9]{10,}/];
  const files = [];
  (function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(js|mjs|md|json|example)$/.test(entry.name) && !entry.name.endsWith('package-lock.json')) files.push(full);
    }
  })(root);
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    // The env example legitimately shows the *shape* of a key prefix in a comment.
    const stripped = file.endsWith('.env.example') ? text.replace(/rzp_test_, LIVE keys start rzp_live_/g, '') : text;
    for (const re of suspect) {
      assert.ok(!re.test(stripped), `${file} appears to contain a secret matching ${re}`);
    }
  }
  const envExample = fs.readFileSync(path.join(root, '.env.example'), 'utf8');
  // Non-secret defaults are allowed: the public app URL, the cookie name,
  // and the Razorpay mode. Every secret-bearing variable must be a bare
  // name with no value. (BACKUP_DIR is deliberately NOT in this set: the
  // merged tree has no local-file backup, so a BACKUP_DIR value in
  // .env.example would fail this test on purpose.)
  const NON_SECRET_DEFAULTS = new Set(['APP_URL', 'SESSION_COOKIE_NAME', 'RAZORPAY_MODE']);
  for (const line of envExample.split('\n')) {
    const m = line.match(/^([A-Z_]+)=(.*)$/);
    if (!m) continue;
    if (!NON_SECRET_DEFAULTS.has(m[1])) {
      assert.equal(m[2].trim(), '', `.env.example must not carry a value for ${m[1]}: ${line}`);
    }
  }
});

test('security: every API response carries the §9.7 security headers', async () => {
  const { ctx } = makeCtx();
  const res = await call(signin, ctx, { method: 'POST', headers: {}, query: {}, body: { email: 'nobody@example.com', password: 'whatever-password' } });
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  assert.equal(res.headers['referrer-policy'], 'no-referrer');
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.match(res.headers['content-type'], /application\/json/);
});

test('security: auth responses never include the raw session token or a password hash', async () => {
  const { ctx, db } = makeCtx();
  await createVerifiedUser(ctx, { password: PASSWORD });
  const login = await call(signin, ctx, { method: 'POST', headers: {}, query: {}, body: { email: 'student@example.com', password: PASSWORD } });
  assert.ok(!JSON.stringify(login.body).includes('password_hash'));
  assert.ok(!JSON.stringify(login.body).includes('token_hash'));
  assert.ok(!JSON.stringify(login.body).includes('scrypt$'));
  const stored = db.tables.sessions[0];
  assert.ok(stored.token_hash.length === 64, 'only the SHA-256 hash is stored');
  assert.ok(!stored.token_hash.includes('lpa_session'));
});
