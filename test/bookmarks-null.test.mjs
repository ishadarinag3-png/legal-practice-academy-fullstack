// bookmarks-null.test.mjs — chapter-level bookmarks (sectionId null)
// through the real /api/me/bookmarks handler (Phase 3, Worker B,
// migration 004: section_id is nullable). A chapter-level bookmark is
// the "Bookmark chapter" button in the browser; before 004 the server
// could not store it at all. Fake in-memory DB; real Postgres is covered
// by the 004 block in test/integration.test.mjs.

import test from 'node:test';
import assert from 'node:assert/strict';
import { call, authedCtx, authedReq } from './helpers/flow.mjs';
import { handle as bookmarks } from '../api/me/bookmarks.js';

test('bookmarks: chapter-level bookmark (sectionId null) round-trips', async () => {
  const { ctx, cookie } = await authedCtx();
  const add = await call(bookmarks, ctx, authedReq(cookie, { method: 'POST', body: { chapterNo: 5, sectionId: null } }));
  assert.equal(add.status, 201, JSON.stringify(add.body));
  assert.equal(add.body.sectionId, null);
  const list = await call(bookmarks, ctx, authedReq(cookie));
  assert.equal(list.body.bookmarks.length, 1);
  assert.equal(list.body.bookmarks[0].chapterNo, 5);
  assert.equal(list.body.bookmarks[0].sectionId, null);
});

test('bookmarks: duplicate chapter-level bookmark is harmless (one row)', async () => {
  const { ctx, cookie } = await authedCtx();
  await call(bookmarks, ctx, authedReq(cookie, { method: 'POST', body: { chapterNo: 5, sectionId: null } }));
  const dup = await call(bookmarks, ctx, authedReq(cookie, { method: 'POST', body: { chapterNo: 5, sectionId: null } }));
  assert.equal(dup.status, 201);
  const list = await call(bookmarks, ctx, authedReq(cookie));
  assert.equal(list.body.bookmarks.length, 1);
});

test('bookmarks: chapter-level and section bookmarks on one chapter coexist', async () => {
  const { ctx, cookie } = await authedCtx();
  await call(bookmarks, ctx, authedReq(cookie, { method: 'POST', body: { chapterNo: 5, sectionId: null } }));
  await call(bookmarks, ctx, authedReq(cookie, { method: 'POST', body: { chapterNo: 5, sectionId: 'c5-3' } }));
  const list = await call(bookmarks, ctx, authedReq(cookie));
  assert.equal(list.body.bookmarks.length, 2);
});

test('bookmarks: DELETE with sectionId null removes only the chapter-level bookmark', async () => {
  const { ctx, cookie } = await authedCtx();
  await call(bookmarks, ctx, authedReq(cookie, { method: 'POST', body: { chapterNo: 5, sectionId: null } }));
  await call(bookmarks, ctx, authedReq(cookie, { method: 'POST', body: { chapterNo: 5, sectionId: 'c5-3' } }));
  const del = await call(bookmarks, ctx, authedReq(cookie, { method: 'DELETE', body: { chapterNo: 5, sectionId: null } }));
  assert.equal(del.status, 200, JSON.stringify(del.body));
  const list = await call(bookmarks, ctx, authedReq(cookie));
  assert.equal(list.body.bookmarks.length, 1);
  assert.equal(list.body.bookmarks[0].sectionId, 'c5-3');
});

test('bookmarks: empty-string section and non-string section are still rejected', async () => {
  const { ctx, cookie } = await authedCtx();
  const empty = await call(bookmarks, ctx, authedReq(cookie, { method: 'POST', body: { chapterNo: 5, sectionId: '' } }));
  assert.equal(empty.status, 400);
  const numeric = await call(bookmarks, ctx, authedReq(cookie, { method: 'POST', body: { chapterNo: 5, sectionId: 3 } }));
  assert.equal(numeric.status, 400);
  const missing = await call(bookmarks, ctx, authedReq(cookie, { method: 'POST', body: { chapterNo: 5 } }));
  assert.equal(missing.status, 400);
});
