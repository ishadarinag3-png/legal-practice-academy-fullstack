import test from 'node:test';
import assert from 'node:assert/strict';
import { collectChapters, buildReport } from '../scripts/import-content.mjs';
import { parsePhaseContentFile, splitArticles, sha256Hex } from '../api/_lib/content-files.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The merged import reads from this repo root by default (index.html +
// content-source/ live in-tree), so no CONTENT_BASE is needed to run
// these tests. CONTENT_BASE may still point at the base tree.
const BASE = process.env.CONTENT_BASE || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('import: collects 200 chapter records — 40 live, 160 not-available', () => {
  const { records, warnings } = collectChapters(BASE);
  assert.equal(records.length, 200);
  assert.equal(records.filter((r) => r.status === 'live').length, 40);
  assert.equal(records.filter((r) => r.status === 'not-available').length, 160);
  assert.ok(records.every((r) => r.chapterNo >= 1 && r.chapterNo <= 200));
  assert.ok(records.every((r) => r.phaseNo === Math.ceil(r.chapterNo / 10)));
  void warnings;
});

test('import: live totals are the TRUE counts — 1,031 sections, 578 MCQs (not the displayed 1,030)', () => {
  const { records } = collectChapters(BASE);
  const live = records.filter((r) => r.status === 'live');
  const sections = live.reduce((s, r) => s + r.sectionCount, 0);
  const mcqs = live.reduce((s, r) => s + r.mcqCount, 0);
  assert.equal(sections, 1031);
  assert.equal(mcqs, 578);
  assert.equal(live.find((r) => r.chapterNo === 30).sectionCount, 26);
});

test('import: chapters 1–20 carry metadata and counts but NO content_html (review §1 ruling 6)', () => {
  const { records } = collectChapters(BASE);
  for (const r of records.filter((x) => x.chapterNo <= 20)) {
    assert.ok(r.title && r.title.length > 2, `chapter ${r.chapterNo} has a title`);
    assert.equal(r.contentHtml, null, `chapter ${r.chapterNo}: content_html must be NULL`);
    assert.equal(r.contentSha256, null, `chapter ${r.chapterNo}: content_sha256 must be NULL`);
    assert.ok(r.sectionCount > 0, `chapter ${r.chapterNo} has counted sections`);
  }
});

test('import: chapters 21–40 carry content with a matching SHA-256', () => {
  const { records } = collectChapters(BASE);
  for (const r of records.filter((x) => x.status === 'live' && x.chapterNo >= 21)) {
    assert.ok(r.title && r.title.length > 2, `chapter ${r.chapterNo} has a title`);
    assert.ok(r.contentHtml && r.contentHtml.includes(`chapter${r.chapterNo}`), `chapter ${r.chapterNo} has content`);
    assert.equal(sha256Hex(r.contentHtml), r.contentSha256, `chapter ${r.chapterNo} hash matches`);
    assert.ok(r.wordCount > 100, `chapter ${r.chapterNo} has words`);
  }
});

test('import: manifest mismatches are reported as warnings, counted values win', () => {
  const { warnings } = collectChapters(BASE);
  assert.ok(warnings.some((w) => w.includes('phase 3') && w.includes('250') && w.includes('251')),
    `expected a phase-3 section-count warning, got: ${warnings.join(' | ')}`);
});

test('import: chapters 41-200 carry roadmap titles and no content', () => {
  const { records } = collectChapters(BASE);
  const ch41 = records.find((r) => r.chapterNo === 41);
  assert.match(ch41.title, /Section 9 CPC/);
  assert.equal(ch41.contentHtml, null);
  assert.equal(ch41.contentSha256, null);
  const ch200 = records.find((r) => r.chapterNo === 200);
  assert.ok(ch200.title && ch200.title.length > 2);
  assert.ok(records.filter((r) => r.chapterNo >= 41).every((r) => r.title));
});

test('import: phase content files parse to 10 articles each', () => {
  for (const phaseNo of [3, 4]) {
    const file = path.join(BASE, 'content-source', `phase0${phaseNo}-content.js`);
    const text = fs.existsSync(file)
      ? fs.readFileSync(file, 'utf8')
      : fs.readFileSync(path.join(BASE, 'civil-practice', `phase-0${phaseNo}`, `phase0${phaseNo}-content.js`), 'utf8');
    const parsed = parsePhaseContentFile(text);
    const articles = splitArticles(parsed.articles);
    assert.equal(articles.size, 10);
    if (parsed.manifest) assert.ok(parsed.manifest.chapters === 10);
  }
});

test('import: front matter is preserved with a matching SHA-256', () => {
  const { frontMatter } = collectChapters(BASE);
  assert.ok(frontMatter, 'front matter must be extracted from the phase-3 payload');
  assert.equal(frontMatter.sha256, sha256Hex(frontMatter.html));
  assert.equal(frontMatter.bytes, 3771);
  assert.equal(frontMatter.sha256.slice(0, 8), '0b5bf405');
});

test('import: the report carries the 21–40 hashes and the 1,031 / 578 totals', () => {
  const { records, frontMatter } = collectChapters(BASE);
  const report = buildReport({ records, frontMatter, dryRun: true });
  assert.equal(report.dry_run, true);
  assert.equal(report.chapters.length, 20);
  assert.equal(report.totals.sections, 1031);
  assert.equal(report.totals.mcqs, 578);
  assert.equal(report.totals.locked_sections, 521);
  assert.equal(report.totals.locked_mcqs, 178);
  assert.equal(report.front_matter.sha256.slice(0, 8), '0b5bf405');
});

test('import: a dry run writes NOTHING — no report file, no front-matter file (N10)', async () => {
  const { importContent } = await import('../scripts/import-content.mjs');
  const reportPath = path.join(BASE, 'docs', 'import-report.json');
  const fmPath = path.join(BASE, 'content-source', 'phase03-front-matter.html');
  const beforeReport = fs.existsSync(reportPath) ? fs.readFileSync(reportPath, 'utf8') : null;
  const beforeFm = fs.existsSync(fmPath) ? fs.readFileSync(fmPath, 'utf8') : null;
  const out = await importContent({ databaseUrl: null, baseDir: BASE, dryRun: true });
  assert.equal(out.dryRun, true);
  assert.equal(out.written, 0);
  const afterReport = fs.existsSync(reportPath) ? fs.readFileSync(reportPath, 'utf8') : null;
  const afterFm = fs.existsSync(fmPath) ? fs.readFileSync(fmPath, 'utf8') : null;
  assert.equal(afterReport, beforeReport, 'dry run must not rewrite docs/import-report.json');
  assert.equal(afterFm, beforeFm, 'dry run must not rewrite content-source/phase03-front-matter.html');
});
