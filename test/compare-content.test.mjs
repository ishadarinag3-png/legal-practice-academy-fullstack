import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { extractAll } from '../scripts/content-extract.mjs';
import { call, authedCtx } from './helpers/flow.mjs';
import { handle as chapter } from '../api/content/chapter/[n].js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Automated content comparison (BUILD-PLAN 2.9, merged tree): every
// chapter 21–40 served by GET /api/content/chapter/:n must be
// byte-identical to the original source files. Runs locally through the
// real handler + a database seeded by the real import extraction.
// The live-deployment form of the same check is scripts/compare-content.mjs.
const SOURCE_DIR = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'content-source',
);

const sha256 = (s) => createHash('sha256').update(s).digest('hex');

test('comparison: all 20 API-served chapters are byte-identical to the source files', async () => {
  const imported = extractAll(SOURCE_DIR);
  const { ctx, db, cookie, user } = await authedCtx();
  const product = db.seed('products', { slug: 'all-phases-2-20', name: 'All Phases 2–20', price_paise: 99900, currency: 'INR', description: '', active: true });
  db.seed('unlocks', { user_id: user.id, product_id: product.id, order_id: null, granted_by: 'payment', revoked_at: null });
  for (const ch of imported.chapters) db.seed('chapters', ch);
  let compared = 0;
  for (const ch of imported.chapters) {
    const res = await call(chapter, ctx, { method: 'GET', headers: { cookie }, query: { n: String(ch.chapter_no) }, body: undefined });
    assert.equal(res.status, 200, `chapter ${ch.chapter_no} must serve 200 to an unlocked user`);
    assert.equal(res.body.content_html, ch.content_html, `chapter ${ch.chapter_no}: served bytes differ from the source file`);
    assert.equal(sha256(res.body.content_html), ch.content_sha256, `chapter ${ch.chapter_no}: served hash differs`);
    assert.equal(res.body.content_sha256, sha256(ch.content_html), `chapter ${ch.chapter_no}: stored hash must equal the source hash`);
    compared += 1;
  }
  assert.equal(compared, 20, 'all 20 locked chapters compared');
});

test('comparison: a locked-out request returns 401/403 and zero lesson bytes for every chapter', async () => {
  const imported = extractAll(SOURCE_DIR);
  const { ctx, db } = await authedCtx();
  for (const ch of imported.chapters) db.seed('chapters', ch);
  for (const ch of imported.chapters) {
    const res = await call(chapter, ctx, { method: 'GET', headers: {}, query: { n: String(ch.chapter_no) }, body: undefined });
    assert.equal(res.status, 401, `chapter ${ch.chapter_no} must refuse a logged-out request`);
    assert.ok(!JSON.stringify(res.body).includes(ch.content_html.slice(0, 100)), `chapter ${ch.chapter_no}: no content bytes may leak`);
  }
});
