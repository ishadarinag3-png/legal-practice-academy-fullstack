import test from 'node:test';
import assert from 'node:assert/strict';
import { call, makeCtx, authedCtx } from './helpers/flow.mjs';
import { handle as contentIndex } from '../api/content/index.js';
import { handle as chapter } from '../api/content/chapter/[n].js';

// Merged tree (review §2 C-1/C-1b): the ONLY chapter route is
// GET /api/content/chapter/:n, snake_case, ch. 1–20 metadata-only
// (content_html null, source 'static'); the index synthesises all 200 rows.

function chapterReq(n, extra = {}) {
  return { method: 'GET', headers: {}, query: { n: String(n) }, body: undefined, ...extra };
}

function seedUnlocked(db, user) {
  const product = db.seed('products', { slug: 'all-phases-2-20', name: 'All Phases 2–20', price_paise: 99900, currency: 'INR', description: '', active: true });
  db.seed('unlocks', { user_id: user.id, product_id: product.id, order_id: null, granted_by: 'admin', revoked_at: null });
  return product;
}

test('content index: synthesises all 200 chapters even before any import', async () => {
  const { ctx } = makeCtx();
  const res = await call(contentIndex, ctx, { method: 'GET', headers: {}, query: {}, body: undefined });
  assert.equal(res.status, 200);
  assert.equal(res.body.chapters.length, 200);
  assert.equal(res.body.chapters[0].chapter_no, 1);
  assert.equal(res.body.chapters[0].status, 'live');
  assert.equal(res.body.chapters[0].requires_unlock, false);
  assert.equal(res.body.chapters[40].chapter_no, 41);
  assert.equal(res.body.chapters[40].status, 'not-available');
  assert.equal(res.body.chapters[40].title, null);
  assert.equal(res.body.chapters[40].requires_unlock, true);
  assert.ok(!('content_html' in res.body.chapters[20]), 'the index never carries lesson text');
  assert.ok(!('imported' in res.body), 'the imported flag is dropped (synthesis makes it redundant)');
});

test('content index: lists imported chapters with real metadata', async () => {
  const { ctx, db } = makeCtx();
  db.seed('chapters', { chapter_no: 21, phase_no: 3, title: 'Contractual Rights', status: 'live', section_count: 25, mcq_count: 10, word_count: 1000 });
  const res = await call(contentIndex, ctx, { method: 'GET', headers: {}, query: {}, body: undefined });
  const ch21 = res.body.chapters.find((c) => c.chapter_no === 21);
  assert.equal(ch21.title, 'Contractual Rights');
  assert.equal(ch21.section_count, 25);
  assert.equal(ch21.requires_unlock, true);
});

test('chapter 1: open to anyone, metadata only, no content_html from the API', async () => {
  const { ctx, db } = makeCtx();
  db.seed('chapters', { chapter_no: 1, phase_no: 1, title: 'Nature and Scope of Civil Law', status: 'live', section_count: 26, mcq_count: 20, word_count: 1000, content_html: null, content_sha256: null });
  const res = await call(chapter, ctx, chapterReq(1));
  assert.equal(res.status, 200);
  assert.equal(res.body.chapter_no, 1);
  assert.equal(res.body.source, 'static');
  assert.equal(res.body.content_html, null, 'free chapters are served by the static files, not the API');
  assert.equal(res.body.content_sha256, null);
  assert.equal(res.body.title, 'Nature and Scope of Civil Law');
});

test('chapter 1: open even with no database row (synthesised)', async () => {
  const { ctx } = makeCtx();
  const res = await call(chapter, ctx, chapterReq(1));
  assert.equal(res.status, 200);
  assert.equal(res.body.chapter_no, 1);
  assert.equal(res.body.title, null);
  assert.equal(res.body.content_html, null);
});

test('chapter 30: locked like all chapters 21-40 (anonymous gets 401, no content)', async () => {
  const { ctx } = makeCtx();
  const res = await call(chapter, ctx, chapterReq(30));
  assert.equal(res.status, 401);
  assert.equal(res.body.content_html, undefined);
});

test('chapter 21: anonymous request gets 401 with no content bytes', async () => {
  const { ctx } = makeCtx();
  const res = await call(chapter, ctx, chapterReq(21));
  assert.equal(res.status, 401);
  assert.equal(res.body.content_html, undefined);
  assert.equal(JSON.stringify(res.body).includes('Chapter 21'), false);
});

test('chapter 21: signed-in without an unlock gets 403 with no content bytes', async () => {
  const { ctx, cookie } = await authedCtx();
  const res = await call(chapter, ctx, chapterReq(21, { headers: { cookie } }));
  assert.equal(res.status, 403);
  assert.equal(res.body.error, 'locked');
  assert.equal(res.body.content_html, undefined);
});

test('chapter 21: signed-in WITH an unlock but no imported content gets 503', async () => {
  const { ctx, db, cookie, user } = await authedCtx();
  seedUnlocked(db, user);
  const res = await call(chapter, ctx, chapterReq(21, { headers: { cookie } }));
  assert.equal(res.status, 503);
  assert.equal(res.body.error, 'content_not_imported');
});

test('chapter 21: signed-in with an unlock AND imported content gets the chapter', async () => {
  const { ctx, db, cookie, user } = await authedCtx();
  seedUnlocked(db, user);
  const html = '<article id="chapter21"><h1>Chapter 21: Test</h1></article>';
  db.seed('chapters', { chapter_no: 21, phase_no: 3, title: 'Test', status: 'live', section_count: 1, mcq_count: 0, word_count: 3, content_html: html, content_sha256: 'deadbeef' });
  const res = await call(chapter, ctx, chapterReq(21, { headers: { cookie } }));
  assert.equal(res.status, 200);
  assert.equal(res.body.source, 'database');
  assert.equal(res.body.content_html, html);
});

test('chapter 41: 404 not_available even for an unlocked user (not yet written)', async () => {
  const { ctx, db, cookie, user } = await authedCtx();
  seedUnlocked(db, user);
  const res = await call(chapter, ctx, chapterReq(41, { headers: { cookie } }));
  assert.equal(res.status, 404);
  assert.equal(res.body.error, 'not_available');
});

test('chapter: invalid numbers are rejected', async () => {
  const { ctx } = makeCtx();
  assert.equal((await call(chapter, ctx, chapterReq(0))).status, 400);
  assert.equal((await call(chapter, ctx, chapterReq(201))).status, 400);
  assert.equal((await call(chapter, ctx, chapterReq('abc'))).status, 400);
});

test('chapter: the old Phase 1 route /api/content/:n does not exist in the merged tree', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  assert.equal(fs.existsSync(path.join(root, 'api', 'content', '[n].js')), false);
});
