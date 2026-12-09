// sync-client.test.mjs — the new /api/me/* client functions in
// assets/api.js (Phase 3, Worker B): postBookmark / deleteBookmark /
// putNote, plus isSignedIn. Loaded in a vm context with a stub `fetch`,
// the same way test/frontend.test.mjs loads api.js. The browser branch
// (window/document) is skipped in the vm, so only the pure client
// functions are exercised here; the sync engine that calls them is
// covered in test/sync-engine.test.mjs.

import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const API_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'api.js');

function loadApi(fetchStub) {
  const code = fs.readFileSync(API_PATH, 'utf8');
  const moduleStub = { exports: {} };
  const ctx = { module: moduleStub, console, fetch: fetchStub };
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  return moduleStub.exports;
}

function okJson(body) {
  return { ok: true, status: 200, json: async () => body };
}

test('LPA exposes the Phase 3 sync client functions', () => {
  const LPA = loadApi(async () => okJson({}));
  for (const fn of ['postBookmark', 'deleteBookmark', 'putNote', 'isSignedIn', 'refreshAuthState']) {
    assert.equal(typeof LPA[fn], 'function', `LPA.${fn} missing`);
  }
});

test('postBookmark: chapter-level bookmark sends sectionId null (not an empty string)', async () => {
  const seen = [];
  const LPA = loadApi(async (url, opts) => {
    seen.push({ url, method: opts.method, body: JSON.parse(opts.body) });
    return okJson({ bookmarked: true, chapterNo: 5, sectionId: null });
  });
  const res = await LPA.postBookmark(5, null);
  assert.equal(res.bookmarked, true);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, '/api/me/bookmarks');
  assert.equal(seen[0].method, 'POST');
  assert.deepEqual(seen[0].body, { chapterNo: 5, sectionId: null });
});

test('postBookmark: section bookmark sends its section id', async () => {
  const seen = [];
  const LPA = loadApi(async (url, opts) => {
    seen.push({ url, method: opts.method, body: JSON.parse(opts.body) });
    return okJson({ bookmarked: true, chapterNo: 5, sectionId: 'c5-3' });
  });
  await LPA.postBookmark(5, 'c5-3');
  assert.deepEqual(seen[0].body, { chapterNo: 5, sectionId: 'c5-3' });
});

test('deleteBookmark: DELETE with a JSON body, chapter-level included', async () => {
  const seen = [];
  const LPA = loadApi(async (url, opts) => {
    seen.push({ url, method: opts.method, body: JSON.parse(opts.body) });
    return okJson({ bookmarked: false, chapterNo: 5, sectionId: null });
  });
  await LPA.deleteBookmark(5, null);
  assert.equal(seen[0].url, '/api/me/bookmarks');
  assert.equal(seen[0].method, 'DELETE');
  assert.deepEqual(seen[0].body, { chapterNo: 5, sectionId: null });
});

test('putNote: PUTs the chapter number and body to /api/me/notes', async () => {
  const seen = [];
  const LPA = loadApi(async (url, opts) => {
    seen.push({ url, method: opts.method, body: JSON.parse(opts.body) });
    return okJson({ chapterNo: 7, body: 'S. 9 CPC', updatedAt: '2026-12-09T10:00:00.000Z' });
  });
  const res = await LPA.putNote(7, 'S. 9 CPC');
  assert.equal(res.body, 'S. 9 CPC');
  assert.equal(seen[0].url, '/api/me/notes');
  assert.equal(seen[0].method, 'PUT');
  assert.deepEqual(seen[0].body, { chapterNo: 7, body: 'S. 9 CPC' });
});

test('sync client functions: a failed request rejects (the engine turns it into a retry)', async () => {
  const LPA = loadApi(async () => ({
    ok: false, status: 500, json: async () => ({ error: 'server_error', message: 'boom' }),
  }));
  await assert.rejects(LPA.postBookmark(5, null), /boom/);
  await assert.rejects(LPA.putNote(7, 'x'), /boom/);
});

test('isSignedIn: false before any sign-in (the engine starts signed-out)', () => {
  const LPA = loadApi(async () => okJson({}));
  assert.equal(LPA.isSignedIn(), false);
});
