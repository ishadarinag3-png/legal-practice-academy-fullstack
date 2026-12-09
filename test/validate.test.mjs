import test from 'node:test';
import assert from 'node:assert/strict';
import { parseBody, parseParams, signupSchema, signinSchema, chapterNoParamSchema } from '../api/_lib/validate.js';

test('signup schema: accepts a valid body, lower-cases and trims the email', () => {
  const out = parseBody(signupSchema, { email: '  Student@Example.COM ', password: 'long-enough-pass' });
  assert.equal(out.email, 'student@example.com');
});

test('signup schema: rejects a short password', () => {
  assert.throws(() => parseBody(signupSchema, { email: 'a@b.com', password: 'short' }), /at least 8 characters/);
});

test('signup schema: rejects a bad email', () => {
  assert.throws(() => parseBody(signupSchema, { email: 'not-an-email', password: 'long-enough-pass' }), /valid email/);
});

test('signup schema: rejects unknown fields (strict mode — no client-supplied trust flags)', () => {
  assert.throws(
    () => parseBody(signupSchema, { email: 'a@b.com', password: 'long-enough-pass', role: 'admin' }),
    /Unrecognized key/,
  );
  assert.throws(
    () => parseBody(signupSchema, { email: 'a@b.com', password: 'long-enough-pass', is_admin: true }),
    /Unrecognized key/,
  );
});

test('signin schema: rejects an empty password', () => {
  assert.throws(() => parseBody(signinSchema, { email: 'a@b.com', password: '' }), /required/);
});

test('chapter param: accepts 1..200, rejects 0, 201 and non-numbers', () => {
  assert.equal(parseParams(chapterNoParamSchema, { n: '21' }).n, 21);
  assert.equal(parseParams(chapterNoParamSchema, { n: '200' }).n, 200);
  assert.throws(() => parseParams(chapterNoParamSchema, { n: '0' }), /between 1 and 200/);
  assert.throws(() => parseParams(chapterNoParamSchema, { n: '201' }), /between 1 and 200/);
  assert.throws(() => parseParams(chapterNoParamSchema, { n: 'abc' }), /integer/);
  assert.throws(() => parseParams(chapterNoParamSchema, { n: '1; DROP TABLE users' }), /integer/);
});
