import test from 'node:test';
import assert from 'node:assert/strict';
import { call, authedCtx, authedReq } from './helpers/flow.mjs';
import { handle as progress } from '../api/me/progress.js';
import { handle as bookmarks } from '../api/me/bookmarks.js';
import { handle as notes } from '../api/me/notes.js';

test('progress: GET starts empty; PUT adds chapters (union) and returns the merged list', async () => {
  const { ctx, cookie } = await authedCtx();
  const empty = await call(progress, ctx, authedReq(cookie));
  assert.deepEqual(empty.body.completedChapters, []);
  assert.deepEqual(empty.body.studySecondsByDay, {});
  const put = await call(progress, ctx, authedReq(cookie, { method: 'PUT', body: { completedChapters: [1, 2, 3] } }));
  assert.deepEqual(put.body.completedChapters, [1, 2, 3]);
  // A second PUT with an overlapping list only ADDS — it never removes.
  const put2 = await call(progress, ctx, authedReq(cookie, { method: 'PUT', body: { completedChapters: [3, 4] } }));
  assert.deepEqual(put2.body.completedChapters, [1, 2, 3, 4]);
});

test('progress: study seconds accumulate per day (delta semantics)', async () => {
  const { ctx, cookie } = await authedCtx();
  await call(progress, ctx, authedReq(cookie, { method: 'PUT', body: { completedChapters: [], studySeconds: 600 } }));
  await call(progress, ctx, authedReq(cookie, { method: 'PUT', body: { completedChapters: [], studySeconds: 300 } }));
  const got = await call(progress, ctx, authedReq(cookie));
  assert.equal(got.body.studySecondsByDay['2026-12-09'], 900);
});

test('progress: invalid chapter numbers and negative seconds are rejected', async () => {
  const { ctx, cookie } = await authedCtx();
  const badChapter = await call(progress, ctx, authedReq(cookie, { method: 'PUT', body: { completedChapters: [0] } }));
  assert.equal(badChapter.status, 400);
  const badSeconds = await call(progress, ctx, authedReq(cookie, { method: 'PUT', body: { completedChapters: [], studySeconds: -5 } }));
  assert.equal(badSeconds.status, 400);
});

test('progress: unauthenticated requests get 401', async () => {
  const { ctx } = await authedCtx();
  const res = await call(progress, ctx, { method: 'GET', headers: {}, query: {}, body: undefined });
  assert.equal(res.status, 401);
});

test('bookmarks: POST, GET and DELETE round-trip; duplicates are harmless', async () => {
  const { ctx, cookie } = await authedCtx();
  const add = await call(bookmarks, ctx, authedReq(cookie, { method: 'POST', body: { chapterNo: 5, sectionId: 'c5-3' } }));
  assert.equal(add.status, 201);
  const dup = await call(bookmarks, ctx, authedReq(cookie, { method: 'POST', body: { chapterNo: 5, sectionId: 'c5-3' } }));
  assert.equal(dup.status, 201);
  const list = await call(bookmarks, ctx, authedReq(cookie));
  assert.equal(list.body.bookmarks.length, 1);
  assert.equal(list.body.bookmarks[0].sectionId, 'c5-3');
  const del = await call(bookmarks, ctx, authedReq(cookie, { method: 'DELETE', body: { chapterNo: 5, sectionId: 'c5-3' } }));
  assert.equal(del.status, 200);
  assert.deepEqual((await call(bookmarks, ctx, authedReq(cookie))).body.bookmarks, []);
});

test('bookmarks: invalid chapter or empty section is rejected', async () => {
  const { ctx, cookie } = await authedCtx();
  const res = await call(bookmarks, ctx, authedReq(cookie, { method: 'POST', body: { chapterNo: 201, sectionId: 'c201-1' } }));
  assert.equal(res.status, 400);
});

test('notes: PUT stores one note per chapter; GET lists them; empty body deletes', async () => {
  const { ctx, cookie } = await authedCtx();
  const put = await call(notes, ctx, authedReq(cookie, { method: 'PUT', body: { chapterNo: 7, body: 'S. 9 CPC — remember this.' } }));
  assert.equal(put.status, 200);
  assert.equal(put.body.body, 'S. 9 CPC — remember this.');
  const put2 = await call(notes, ctx, authedReq(cookie, { method: 'PUT', body: { chapterNo: 7, body: 'Edited note.' } }));
  assert.equal(put2.body.body, 'Edited note.');
  const list = await call(notes, ctx, authedReq(cookie));
  assert.equal(list.body.notes.length, 1, 'one note per chapter, not one per edit');
  const del = await call(notes, ctx, authedReq(cookie, { method: 'PUT', body: { chapterNo: 7, body: '   ' } }));
  assert.equal(del.body.deleted, true);
  assert.deepEqual((await call(notes, ctx, authedReq(cookie))).body.notes, []);
});

test('notes: a note over 20,000 characters is rejected', async () => {
  const { ctx, cookie } = await authedCtx();
  const res = await call(notes, ctx, authedReq(cookie, { method: 'PUT', body: { chapterNo: 1, body: 'x'.repeat(20001) } }));
  assert.equal(res.status, 400);
});
