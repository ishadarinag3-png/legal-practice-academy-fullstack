// phase.test.mjs — GET /api/content/phase/:n (Phase 3, Worker C).
// The phase endpoint is metadata ONLY: phase titles, the chapter list with
// numbers/titles/status/counts, section/MCQ totals, free/locked status.
// It NEVER carries lesson text (no content_html, no sections, no MCQs).
// Phase titles are stored data, not invented: English titles are verbatim
// from the syllabus roadmap (index.html); Punjabi titles exist only where
// the source files store one (phases 2–4) and are null elsewhere — the
// source-guard test below proves that.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { call, makeCtx } from './helpers/flow.mjs';
import { handle as phase } from '../api/content/phase/[n].js';
import { PHASES } from '../api/_lib/phase-meta.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function phaseReq(n, extra = {}) {
  return { method: 'GET', headers: {}, query: { n: String(n) }, body: undefined, ...extra };
}

function seedPhase(db, phaseNo, counts = {}) {
  const from = (phaseNo - 1) * 10 + 1;
  for (let i = 0; i < 10; i += 1) {
    const n = from + i;
    const c = counts[n] || { section_count: 25, mcq_count: 10, word_count: 1000 };
    db.seed('chapters', {
      chapter_no: n, phase_no: phaseNo, title: `Chapter ${n} title`, status: 'live',
      section_count: c.section_count, mcq_count: c.mcq_count, word_count: c.word_count,
      content_html: `<article>LESSON TEXT chapter ${n} c${n}-1 <fieldset data-answer="x"></article>`,
      content_sha256: 'deadbeef',
    });
  }
}

test('phase 1: free, live, chapters 1–10, no content bytes', async () => {
  const { ctx } = makeCtx();
  const res = await call(phase, ctx, phaseReq(1));
  assert.equal(res.status, 200);
  assert.equal(res.body.phase_no, 1);
  assert.equal(res.body.title_en, 'Civil law foundations');
  assert.equal(res.body.title_pa, null, 'no Punjabi phase title is stored for phase 1');
  assert.equal(res.body.free, true);
  assert.equal(res.body.requires_unlock, false);
  assert.equal(res.body.status, 'live');
  assert.equal(res.body.chapters.length, 10);
  assert.deepEqual(res.body.chapters.map((c) => c.chapter_no), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.ok(res.body.chapters.every((c) => c.requires_unlock === false));
  assert.ok(!JSON.stringify(res.body).includes('content_html'), 'metadata only — never lesson text');
});

test('phase 3: locked phase returns metadata + totals, still no content bytes', async () => {
  const { ctx, db } = makeCtx();
  seedPhase(db, 3);
  const res = await call(phase, ctx, phaseReq(3));
  assert.equal(res.status, 200);
  assert.equal(res.body.phase_no, 3);
  assert.equal(res.body.title_en, 'Identification of substantive legal rights');
  assert.equal(res.body.title_pa, 'ਕਾਨੂੰਨੀ ਹੱਕਾਂ ਦੀ ਪਛਾਣ');
  assert.equal(res.body.free, false);
  assert.equal(res.body.requires_unlock, true);
  assert.equal(res.body.status, 'live');
  assert.equal(res.body.section_count, 250);
  assert.equal(res.body.mcq_count, 100);
  assert.equal(res.body.word_count, 10000);
  assert.equal(res.body.chapters.length, 10);
  assert.equal(res.body.chapters[0].title, 'Chapter 21 title');
  assert.equal(res.body.chapters[0].requires_unlock, true);
  // Even though the seeded rows carry content_html, the response must not.
  const json = JSON.stringify(res.body);
  assert.ok(!json.includes('content_html'), 'no lesson HTML may leak');
  assert.ok(!json.includes('LESSON TEXT'), 'no lesson body text may leak');
  assert.ok(!json.includes('c21-1'), 'no section ids may leak');
  assert.ok(!json.includes('<fieldset'), 'no MCQ markup may leak');
  assert.ok(!json.includes('data-answer'), 'no MCQ answers may leak');
});

test('phase 3: partial import is reported honestly (partial status, partial totals)', async () => {
  const { ctx, db } = makeCtx();
  db.seed('chapters', {
    chapter_no: 21, phase_no: 3, title: 'Contractual Rights', status: 'live',
    section_count: 25, mcq_count: 10, word_count: 1000,
  });
  db.seed('chapters', {
    chapter_no: 22, phase_no: 3, title: 'Sale of Goods', status: 'live',
    section_count: 25, mcq_count: 10, word_count: 2000,
  });
  const res = await call(phase, ctx, phaseReq(3));
  assert.equal(res.status, 200);
  assert.equal(res.body.status, 'partial', 'only 2 of 10 chapters are live');
  assert.equal(res.body.section_count, 50, 'totals sum only the chapters that have counts');
  assert.equal(res.body.mcq_count, 20);
  assert.equal(res.body.word_count, 3000);
  assert.equal(res.body.chapters.find((c) => c.chapter_no === 23).status, 'not-available');
  assert.equal(res.body.chapters.find((c) => c.chapter_no === 23).title, null);
});

test('phase 5: outline-only phase, totals unknown (null) before any import', async () => {
  const { ctx } = makeCtx();
  const res = await call(phase, ctx, phaseReq(5));
  assert.equal(res.status, 200);
  assert.equal(res.body.phase_no, 5);
  assert.equal(res.body.title_en, 'Jurisdiction and maintainability');
  assert.equal(res.body.title_pa, null, 'no Punjabi phase title is stored for phase 5');
  assert.equal(res.body.free, false);
  assert.equal(res.body.requires_unlock, true);
  assert.equal(res.body.status, 'not-available');
  assert.equal(res.body.section_count, null, 'no chapter has counts yet — unknown, not zero');
  assert.equal(res.body.mcq_count, null);
  assert.equal(res.body.word_count, null);
  assert.equal(res.body.chapters.length, 10);
  assert.deepEqual(res.body.chapters.map((c) => c.chapter_no), [41, 42, 43, 44, 45, 46, 47, 48, 49, 50]);
  assert.ok(res.body.chapters.every((c) => c.title === null));
  assert.ok(!JSON.stringify(res.body).includes('content_html'));
});

test('phase: invalid numbers are rejected', async () => {
  const { ctx } = makeCtx();
  assert.equal((await call(phase, ctx, phaseReq(0))).status, 400);
  assert.equal((await call(phase, ctx, phaseReq(0))).body.error, 'validation_error');
  assert.equal((await call(phase, ctx, phaseReq(21))).status, 400);
  assert.equal((await call(phase, ctx, phaseReq('abc'))).status, 400);
});

test('phase: unknown query fields are rejected (.strict() validation)', async () => {
  const { ctx } = makeCtx();
  const res = await call(phase, ctx, { method: 'GET', headers: {}, query: { n: '3', surprise: '1' }, body: undefined });
  assert.equal(res.status, 400);
  assert.equal(res.body.error, 'validation_error');
});

test('phase: wrong method is rejected', async () => {
  const { ctx } = makeCtx();
  const res = await call(phase, ctx, { method: 'POST', headers: {}, query: { n: '1' }, body: {} });
  assert.equal(res.status, 405);
});

test('phase titles: English titles match the stored syllabus roadmap verbatim', () => {
  const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.equal(PHASES.length, 20);
  for (const p of PHASES) {
    assert.equal(p.chapter_from, (p.phase_no - 1) * 10 + 1);
    assert.equal(p.chapter_to, p.phase_no * 10);
    // Roadmap lines read e.g. "Phase 03 — Identification of substantive legal rights · 0/10".
    const re = new RegExp(`Phase ${String(p.phase_no).padStart(2, '0')} — ([^·]+) · \\d+/10`);
    const m = indexHtml.match(re);
    assert.ok(m, `roadmap line for phase ${p.phase_no} must exist in index.html`);
    assert.equal(p.title_en, m[1].trim(), `phase ${p.phase_no} English title must match the roadmap`);
  }
});

test('phase titles: Punjabi titles exist only where a source file stores one', () => {
  const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const phase03 = fs.readFileSync(path.join(ROOT, 'content-source', 'phase03-content.js'), 'utf8');
  const phase04 = fs.readFileSync(path.join(ROOT, 'content-source', 'phase04-content.js'), 'utf8');
  const byNo = new Map(PHASES.map((p) => [p.phase_no, p]));
  // Stored Punjabi phase titles: phase 2 (index.html heading), phase 3
  // (phase03-content.js heading), phase 4 (phase04-content.js heading).
  assert.equal(byNo.get(2).title_pa, 'ਮੁਵੱਕਲ ਅਤੇ ਕੇਸ ਦੀ ਮੁੱਢਲੀ ਜਾਂਚ');
  assert.ok(indexHtml.includes(byNo.get(2).title_pa));
  assert.equal(byNo.get(3).title_pa, 'ਕਾਨੂੰਨੀ ਹੱਕਾਂ ਦੀ ਪਛਾਣ');
  assert.ok(phase03.includes(byNo.get(3).title_pa));
  assert.equal(byNo.get(4).title_pa, 'ਸਹੀ ਕਾਨੂੰਨੀ ਰਾਹਤ ਦੀ ਚੋਣ');
  assert.ok(phase04.includes(byNo.get(4).title_pa));
  // Everywhere else there is no stored Punjabi phase title — null, never invented.
  for (const n of [1, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20]) {
    assert.equal(byNo.get(n).title_pa, null, `phase ${n} has no stored Punjabi title`);
  }
});
