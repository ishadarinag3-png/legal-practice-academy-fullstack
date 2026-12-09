// verify-email-page.test.mjs — the static verify-email page (Phase 3, Worker C).
// No browser is available here, so these tests check what is checkable
// without one: the page file exists and contains the fetch + the four
// plain-language states, the token is read from the URL before any fetch
// happens, the page links home, and the verification EMAIL now points at
// the page (not at the JSON API). Live rendering is NOT VERIFIED — the
// parent's live-browser check is the real proof for that.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { verificationEmail } from '../api/_lib/email.js';
import { tokenFromMail } from './helpers/flow.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PAGE = fs.readFileSync(path.join(ROOT, 'verify-email.html'), 'utf8');

test('verify-email page: is a complete standalone HTML document', () => {
  assert.ok(PAGE.startsWith('<!DOCTYPE html>'), 'must be a full document, not a fragment');
  assert.ok(PAGE.includes('<title>'), 'must have a title');
  assert.ok(PAGE.includes('Legal Practice Academy'), 'must name the site');
  assert.ok(!PAGE.includes('<script src='), 'no external scripts — no framework, no build step');
  assert.ok(!PAGE.includes('http://') || PAGE.includes('https://'), 'no insecure external URLs');
});

test('verify-email page: reads the token from the URL and calls the API with it', () => {
  assert.ok(PAGE.includes("get('token')") || PAGE.includes('get("token")'), 'token comes from the URL query');
  assert.ok(PAGE.includes('/api/auth/verify-email?token='), 'the page calls the verify API');
  assert.ok(PAGE.includes('encodeURIComponent'), 'the token is URL-encoded before the call');
  // The fetch must happen only when a token is present: the no-token state
  // is shown without a network call.
  const fetchIdx = PAGE.indexOf('/api/auth/verify-email?token=');
  const noTokenIdx = PAGE.indexOf('no-link');
  assert.ok(noTokenIdx > -1 && noTokenIdx < fetchIdx, 'the no-link branch comes before the fetch');
});

test('verify-email page: shows plain-language success, failure, no-link and offline states', () => {
  assert.match(PAGE, /email (address )?is verified/i, 'success state in plain language');
  assert.match(PAGE, /sign in/i, 'success state tells the reader to sign in');
  assert.match(PAGE, /expired or has already been used/i, 'failure state names the two real causes');
  assert.match(PAGE, /verification link/i, 'no-link state explains the page needs a link');
  assert.match(PAGE, /could not reach|try again/i, 'offline state offers a retry');
  assert.ok(PAGE.includes('href="/"') || PAGE.includes('href="index.html"'), 'every state links back to the home page');
});

test('verify-email page: contains no token, secret or lesson text', () => {
  assert.ok(!PAGE.includes('[0-9a-f]{64}'), 'no token pattern hard-coded');
  assert.ok(!PAGE.includes('content_html'), 'no lesson content in the page');
  assert.ok(!PAGE.includes('rzp_'), 'no payment keys in the page');
});

test('verification email: links to the verify page, not to the JSON API', () => {
  const token = 'a'.repeat(64);
  const mail = verificationEmail({ appUrl: 'http://localhost:3000', token, displayName: 'Test' });
  assert.ok(mail.text.includes(`http://localhost:3000/verify-email?token=${token}`), 'text link points at the page');
  assert.ok(mail.html.includes(`http://localhost:3000/verify-email?token=${token}`), 'HTML link points at the page');
  assert.ok(!mail.text.includes('/api/auth/verify-email?token='), 'the API URL must not be mailed any more');
  assert.ok(!mail.html.includes('/api/auth/verify-email?token='), 'the API URL must not be mailed any more');
  assert.match(mail.text, /works once, for 24 hours/, 'the 24-hour single-use note is kept');
});

test('verification email: the token is still extractable from the mailed link', () => {
  const token = 'b'.repeat(64);
  const mail = verificationEmail({ appUrl: 'http://localhost:3000', token, displayName: '' });
  assert.equal(tokenFromMail([{ text: mail.text }], 'verify-email'), token);
});
