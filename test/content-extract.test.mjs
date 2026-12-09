// Tests for scripts/content-extract.mjs — the Phase 2 content import's
// extraction step. These tests run against the REAL source files in
// content-source/ (byte-identical copies of the removed public files).
// They prove the import splits the two phase files into per-chapter
// payloads WITHOUT changing a single byte of lesson text.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  extractAll,
  splitArticles,
  chapterMeta,
  splitPhase3Section,
  loadPhasePayload,
} from '../scripts/content-extract.mjs';

const SOURCE_DIR = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'content-source',
);

// [chapter_no, title, numbered sections, MCQs] — audited counts from
// Phase 0 curriculum-record.md (Worker A). These are the ground truth
// the import must reproduce.
const EXPECTED = [
  [21, 'Contractual Rights', 25, 10],
  [22, 'Sale of Goods, Partnership, Agency and Business Obligations', 25, 10],
  [23, 'Ownership, Possession and Transfer of Property', 25, 10],
  [24, 'Sale Deed, Mortgage, Lease, Gift and Registration', 25, 10],
  [25, 'Inheritance, Wills and Succession', 25, 10],
  [26, 'Matrimonial Rights, Maintenance and Guardianship', 25, 10],
  [27, 'Punjab Revenue Law and Agricultural Land Rights', 25, 10],
  [28, 'Tenancy, Rent and Village Common Lands', 25, 10],
  [29, 'Tort, Negligence, Nuisance and Civil Liability', 25, 10],
  [30, 'Consumer, Banking, Employment, Commercial and Statutory Rights', 26, 10],
  [31, 'Recovery of Money and Contractual Damages', 27, 8],
  [32, 'Declaration of Civil Rights', 27, 8],
  [33, 'Permanent and Mandatory Injunction', 27, 8],
  [34, 'Recovery of Possession and Mesne Profits', 27, 8],
  [35, 'Specific Performance of Contract', 27, 8],
  [36, 'Cancellation and Rectification of Instruments', 27, 8],
  [37, 'Partition and Separate Possession', 27, 8],
  [38, 'Accounts, Mortgage and Business Dissolution', 27, 8],
  [39, 'Compensation and Statutory Relief', 27, 8],
  [40, 'Alternative Remedies, Consequential Relief and Multiple Claims', 27, 6],
];

test('loadPhasePayload reads both source files and exposes their payload keys', () => {
  const p3 = loadPhasePayload(path.join(SOURCE_DIR, 'phase03-content.js'));
  assert.deepEqual(Object.keys(p3).sort(), ['articles', 'css', 'manifest', 'nav', 'phase3', 'road']);
  const p4 = loadPhasePayload(path.join(SOURCE_DIR, 'phase04-content.js'));
  assert.deepEqual(Object.keys(p4).sort(), ['articles', 'cards', 'count', 'gloss', 'options', 'road']);
});

test('splitArticles splits each phase file into 10 byte-identical article chunks', () => {
  for (const file of ['phase03-content.js', 'phase04-content.js']) {
    const p = loadPhasePayload(path.join(SOURCE_DIR, file));
    const parts = splitArticles(p.articles);
    assert.equal(parts.length, 10, `${file}: expected 10 articles`);
    // Joining the parts must reproduce the source string byte for byte.
    assert.equal(parts.join(''), p.articles, `${file}: split is not byte-identical`);
    for (const part of parts) {
      assert.match(part, /^<article\b/, 'article must start with <article');
      assert.ok(part.endsWith('</article>'), 'article must end with </article>');
    }
  }
  const p3 = loadPhasePayload(path.join(SOURCE_DIR, 'phase03-content.js'));
  assert.deepEqual(
    splitArticles(p3.articles).map((a) => a.match(/id="chapter(\d+)"/)[1]),
    ['21', '22', '23', '24', '25', '26', '27', '28', '29', '30'],
  );
  const p4 = loadPhasePayload(path.join(SOURCE_DIR, 'phase04-content.js'));
  assert.deepEqual(
    splitArticles(p4.articles).map((a) => a.match(/id="chapter(\d+)"/)[1]),
    ['31', '32', '33', '34', '35', '36', '37', '38', '39', '40'],
  );
});

test('chapterMeta reproduces the audited title/section/MCQ counts for all 20 chapters', () => {
  const all = extractAll(SOURCE_DIR);
  assert.equal(all.chapters.length, 20);
  for (const [no, title, sections, mcqs] of EXPECTED) {
    const ch = all.chapters.find((c) => c.chapter_no === no);
    assert.ok(ch, `chapter ${no} missing from import`);
    assert.equal(ch.title, title, `chapter ${no} title`);
    assert.equal(ch.phase_no, no <= 30 ? 3 : 4, `chapter ${no} phase`);
    assert.equal(ch.section_count, sections, `chapter ${no} sections`);
    assert.equal(ch.mcq_count, mcqs, `chapter ${no} MCQs`);
    assert.equal(ch.status, 'live', `chapter ${no} status`);
    assert.match(ch.content_sha256, /^[0-9a-f]{64}$/, `chapter ${no} sha256`);
    assert.ok(ch.byte_count > 10000, `chapter ${no} should be a large payload`);
    assert.ok(ch.word_count > 1000, `chapter ${no} word count`);
  }
});

test('chapter payloads contain no executable script tags', () => {
  const all = extractAll(SOURCE_DIR);
  for (const ch of all.chapters) {
    assert.ok(!/<script/i.test(ch.content_html), `chapter ${ch.chapter_no} contains <script`);
    assert.ok(!/javascript:/i.test(ch.content_html), `chapter ${ch.chapter_no} contains javascript: URL`);
  }
});

test('extraction is deterministic: same input gives the same hashes', () => {
  const a = extractAll(SOURCE_DIR);
  const b = extractAll(SOURCE_DIR);
  assert.deepEqual(
    a.chapters.map((c) => c.content_sha256),
    b.chapters.map((c) => c.content_sha256),
  );
  assert.equal(a.source_sha256.phase03, b.source_sha256.phase03);
  assert.equal(a.source_sha256.phase04, b.source_sha256.phase04);
});

test('totals: 521 numbered sections and 178 MCQs across chapters 21–40', () => {
  const all = extractAll(SOURCE_DIR);
  assert.equal(all.chapters.reduce((s, c) => s + c.section_count, 0), 521);
  assert.equal(all.chapters.reduce((s, c) => s + c.mcq_count, 0), 178);
  // Phase 3 total is 251 (chapter 30 has 26 sections), NOT the 250 the
  // phase-03 source manifest claims. The audit (F1) proved the manifest
  // wrong; the import records the true counted number.
  const p3sections = all.chapters.filter((c) => c.phase_no === 3).reduce((s, c) => s + c.section_count, 0);
  assert.equal(p3sections, 251);
  assert.equal(all.source_manifest.phase03.sections, 250, 'source manifest claims 250');
  assert.notEqual(all.source_manifest.phase03.sections, p3sections, 'manifest claim differs from counted truth');
});

test('splitPhase3Section separates the directory from the front-matter block byte-identically', () => {
  const p3 = loadPhasePayload(path.join(SOURCE_DIR, 'phase03-content.js'));
  const { directory_html, front_matter_html } = splitPhase3Section(p3.phase3);
  assert.equal(directory_html + front_matter_html, p3.phase3, 'split must be byte-identical');
  assert.ok(directory_html.includes('chap-grid'), 'directory part holds the chapter cards');
  assert.ok(directory_html.includes('Phase 3 final integrated assessment'), 'directory part holds the assessment button');
  assert.ok(!directory_html.includes('Phase 03 original front matter'), 'directory part has no front matter');
  assert.ok(front_matter_html.startsWith('<details class="section"><summary>Phase 03 original front matter'), 'front matter starts at the marker');
  assert.ok(front_matter_html.includes('CHAPTER NAVIGATOR'), 'front matter holds the chapter navigator');
  assert.ok(front_matter_html.includes('PREMIUM ILLUSTRATED EDITION'), 'front matter holds the edition line');
});

test('chapterMeta rejects a payload that does not look like a chapter article', () => {
  assert.throws(() => chapterMeta('<p>not an article</p>'), /chapter article/);
  assert.throws(() => chapterMeta('<article id="chapter99"><h1>Nope</h1></article>'), /chapter article/);
});
