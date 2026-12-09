import test from 'node:test';
import assert from 'node:assert/strict';
import { hashPassword, verifyPassword, randomToken, sha256Hex } from '../api/_lib/passwords.js';

test('scrypt: hash verifies with the right password and rejects the wrong one', () => {
  const hash = hashPassword('correct horse battery staple');
  assert.equal(verifyPassword('correct horse battery staple', hash), true);
  assert.equal(verifyPassword('wrong password', hash), false);
  assert.equal(verifyPassword('', hash), false);
});

test('scrypt: stored format is scrypt$N$r$p$salt$hash with a per-password salt', () => {
  const a = hashPassword('same-password');
  const b = hashPassword('same-password');
  assert.notEqual(a, b, 'two hashes of the same password must differ (random salt)');
  assert.match(a, /^scrypt\$16384\$8\$1\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
});

test('scrypt: tampered or malformed stored hashes never verify', () => {
  const hash = hashPassword('password123');
  const tampered = hash.slice(0, -2) + 'ff';
  assert.equal(verifyPassword('password123', tampered), false);
  assert.equal(verifyPassword('password123', 'not-a-hash'), false);
  assert.equal(verifyPassword('password123', ''), false);
  assert.equal(verifyPassword('password123', null), false);
});

test('scrypt: an 8-character minimum password hashes (policy is enforced by zod, not here)', () => {
  assert.equal(verifyPassword('12345678', hashPassword('12345678')), true);
});

test('tokens: random tokens are unique and SHA-256 hashes are stable', () => {
  const tokens = new Set(Array.from({ length: 20 }, () => randomToken(32)));
  assert.equal(tokens.size, 20);
  assert.equal(sha256Hex('abc'), sha256Hex('abc'));
  assert.notEqual(sha256Hex('abc'), sha256Hex('abd'));
  assert.match(sha256Hex('abc'), /^[0-9a-f]{64}$/);
});
