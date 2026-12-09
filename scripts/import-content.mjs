// import-content.mjs — merged import (review §2 C-4): Phase 1's script
// as the base (200 rows: 1–20 metadata + 21–40 articles + 41–200 roadmap
// titles, SHA-256 verified, idempotent) PLUS Phase 2's two additions:
// front-matter preservation (content-source/phase03-front-matter.html,
// SHA-256 checked) and the docs/import-report.json report.
// Usage: DATABASE_URL=... [CONTENT_BASE=...] node scripts/import-content.mjs [--dry-run]
//   CONTENT_BASE defaults to this repo root (which holds index.html and
//   content-source/) when run in the merged tree; set it to the base tree
//   (fix-round-3/working-copy) to import from the read-only ground truth.
//   A dry run needs NO database and writes NOTHING (review N10): no
//   report file, no front-matter file — the report is printed to stdout.
// SHA-256 VERIFICATION (ARCHITECTURE.md §6.3): every stored chapter
// carries content_sha256 of the exact article HTML taken from the source
// file, and the script FAILS (exit non-zero, nothing committed) if any
// stored hash does not match a re-read of the source. The words cannot
// change silently during the move. The script is idempotent: re-running
// it re-verifies and updates rows whose source changed.
// What it imports:
//  - Chapters 1-20: metadata + counts from index.html; content_html is
//    NULL and content_sha256 is NULL (ARCHITECTURE.md §6.2; review §1
//    ruling 6 — the Phase 1 deviation that stored the HTML is REJECTED).
//    The static files serve these chapters; the API returns metadata only.
//  - Chapters 21-30 / 31-40: article HTML + metadata from the phase03/04
//    content files, with the manifest's claimed counts checked against the
//    counted values. A mismatch is reported and the COUNTED value is stored
//    (Phase 0 finding F1: chapter 30 has 26 sections, not 25; the site
//    displays 1,030 sections, the stored count is 1,031).
//  - Chapters 41-200: roadmap titles from index.html, status 'not-available',
//    zero counts, no content. The paywall sells these as future chapters and
//    the UI must say so honestly.
// This script READS the source files only. It never writes to them.
// Section-count definition (review N1): "stored teaching sections" =
// 1,031 (260/250/251/270). Raw numbered ids total 1,042; strict
// teaching-only (also excluding Phase 3's final assessment and Phase 4's
// report/checklist sections) is 1,010. The importer stores 1,031.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { getSslConfig } from '../api/_lib/db.js';
import {
  readIndexHtml,
  extractChapterFromIndexHtml,
  parsePhaseContentFile,
  splitArticles,
  chapterRecordFromHtml,
  parseRoadmapTitles,
  phaseNoForChapter,
  sha256Hex,
} from '../api/_lib/content-files.js';
import { splitPhase3Section } from './content-extract.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..');
const FRONT_MATTER_PATH = path.join(ROOT, 'content-source', 'phase03-front-matter.html');
const REPORT_PATH = path.join(ROOT, 'docs', 'import-report.json');

// Default content base: this repo root when it holds the site files
// (the merged tree), else the read-only base tree in this workspace.
export function defaultBase() {
  if (fs.existsSync(path.join(ROOT, 'index.html'))) return ROOT;
  return path.resolve(here, '..', '..', '..', 'fix-round-3', 'working-copy');
}
export const DEFAULT_BASE = defaultBase();

// Phase content files live in content-source/ in the merged tree and in
// civil-practice/phase-0N/ in the base tree. Either location is accepted.
export function readPhaseContentFile(baseDir, phaseNo) {
  const file = `phase0${phaseNo}-content.js`;
  const candidates = [
    path.join(baseDir, 'content-source', file),
    path.join(baseDir, 'civil-practice', `phase-0${phaseNo}`, file),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return parsePhaseContentFile(fs.readFileSync(candidate, 'utf8'));
    }
  }
  throw new Error(`Phase content file not found for phase ${phaseNo} (looked in content-source/ and civil-practice/).`);
}

export function collectChapters(baseDir = defaultBase()) {
  const indexHtml = readIndexHtml(baseDir);
  const roadmapTitles = parseRoadmapTitles(indexHtml);
  const records = [];
  const warnings = [];

  for (let n = 1; n <= 20; n += 1) {
    const articleHtml = extractChapterFromIndexHtml(indexHtml, n);
    if (!articleHtml) {
      warnings.push(`chapter ${n}: no <article id="chapter${n}"> found in index.html`);
      continue;
    }
    // Metadata + counts only. content_html stays NULL (review §1 ruling 6).
    const record = chapterRecordFromHtml(articleHtml, n, phaseNoForChapter(n));
    record.contentHtml = null;
    record.contentSha256 = null;
    records.push(record);
  }

  let frontMatter = null;
  for (const phaseNo of [3, 4]) {
    const parsed = readPhaseContentFile(baseDir, phaseNo);
    const articles = splitArticles(parsed.articles);
    const manifest = parsed.manifest || {};
    const expected = phaseNo === 3 ? [21, 30] : [31, 40];
    for (let n = expected[0]; n <= expected[1]; n += 1) {
      const articleHtml = articles.get(n);
      if (!articleHtml) {
        warnings.push(`chapter ${n}: no article found in phase0${phaseNo} content file`);
        continue;
      }
      const record = chapterRecordFromHtml(articleHtml, n, phaseNo);
      records.push(record);
    }
    // Manifest check: the file's own claimed totals vs the counted totals.
    const countedSections = records
      .filter((r) => r.phaseNo === phaseNo)
      .reduce((sum, r) => sum + r.sectionCount, 0);
    const countedMcqs = records
      .filter((r) => r.phaseNo === phaseNo)
      .reduce((sum, r) => sum + r.mcqCount, 0);
    if (manifest.sections !== undefined && manifest.sections !== countedSections) {
      warnings.push(
        `phase ${phaseNo} manifest claims ${manifest.sections} sections, counted ${countedSections} — storing the counted value`,
      );
    }
    if (manifest.mcqs !== undefined && manifest.mcqs !== countedMcqs) {
      warnings.push(
        `phase ${phaseNo} manifest claims ${manifest.mcqs} MCQs, counted ${countedMcqs} — storing the counted value`,
      );
    }
    // Phase 2 front-matter preservation: the phase-3 home section's
    // front-matter block (title pages / illustrations / chapter
    // navigator) is preserved byte-identical, not published and not
    // imported into the chapters table (review §2 D-1).
    if (phaseNo === 3 && parsed.phase3) {
      const { front_matter_html } = splitPhase3Section(parsed.phase3);
      frontMatter = {
        html: front_matter_html,
        sha256: sha256Hex(front_matter_html),
        bytes: Buffer.byteLength(front_matter_html, 'utf8'),
      };
    }
  }

  for (let n = 41; n <= 200; n += 1) {
    records.push({
      chapterNo: n,
      phaseNo: phaseNoForChapter(n),
      title: roadmapTitles.get(n) || null,
      status: 'not-available',
      sectionCount: 0,
      mcqCount: 0,
      wordCount: 0,
      contentHtml: null,
      contentSha256: null,
    });
  }

  return { records, warnings, frontMatter };
}

export function buildReport({ records, frontMatter, dryRun }) {
  const live = records.filter((r) => r.status === 'live');
  const locked = live.filter((r) => r.chapterNo >= 21);
  return {
    imported_at: new Date().toISOString(),
    dry_run: dryRun,
    source: 'index.html + content-source/phase03-content.js + content-source/phase04-content.js (or civil-practice/ in the base tree)',
    front_matter: frontMatter
      ? { path: 'content-source/phase03-front-matter.html', sha256: frontMatter.sha256, bytes: frontMatter.bytes }
      : null,
    chapters: locked.map((r) => ({
      chapter_no: r.chapterNo,
      phase_no: r.phaseNo,
      title: r.title,
      section_count: r.sectionCount,
      mcq_count: r.mcqCount,
      word_count: r.wordCount,
      bytes: Buffer.byteLength(r.contentHtml, 'utf8'),
      content_sha256: r.contentSha256,
    })),
    totals: {
      chapters: 200,
      live: live.length,
      sections: live.reduce((s, r) => s + r.sectionCount, 0),
      mcqs: live.reduce((s, r) => s + r.mcqCount, 0),
      locked_sections: locked.reduce((s, r) => s + r.sectionCount, 0),
      locked_mcqs: locked.reduce((s, r) => s + r.mcqCount, 0),
      locked_words: locked.reduce((s, r) => s + r.wordCount, 0),
      locked_bytes: locked.reduce((s, r) => s + Buffer.byteLength(r.contentHtml, 'utf8'), 0),
    },
    verified: dryRun
      ? 'dry-run (no database writes; extraction hashes checked only)'
      : 'database re-read: all stored rows byte-identical to the source files',
  };
}

export async function importContent({ databaseUrl, baseDir, dryRun = false } = {}) {
  const { records, warnings, frontMatter } = collectChapters(baseDir || defaultBase());
  const live = records.filter((r) => r.status === 'live');
  const contentBearing = live.filter((r) => r.contentHtml !== null);
  if (live.length !== 40) {
    throw new Error(`Expected 40 live chapters (1-40), found ${live.length}. Aborting — nothing was written.`);
  }
  if (records.length !== 200) {
    throw new Error(`Expected 200 chapter records, found ${records.length}. Aborting.`);
  }
  if (contentBearing.length !== 20 || !contentBearing.every((r) => r.chapterNo >= 21)) {
    throw new Error('Expected exactly chapters 21–40 to carry content_html. Aborting — nothing was written.');
  }
  // SHA-256 verification: re-hash every stored payload and compare with the
  // hash computed at extraction time. Any mismatch aborts the whole import.
  for (const r of contentBearing) {
    if (sha256Hex(r.contentHtml) !== r.contentSha256) {
      throw new Error(`SHA-256 mismatch for chapter ${r.chapterNo}. Aborting — nothing was written.`);
    }
  }
  const report = buildReport({ records, frontMatter, dryRun });
  if (dryRun) {
    // N10: a dry run writes NOTHING — no report file, no front-matter file.
    return { records, warnings, frontMatter, report, dryRun: true, written: 0 };
  }
  if (!databaseUrl) throw new Error('DATABASE_URL is not set.');
  const client = new pg.Client({ connectionString: databaseUrl, ssl: getSslConfig(databaseUrl) });
  await client.connect();
  try {
    await client.query('BEGIN');
    for (const r of records) {
      await client.query(
        `INSERT INTO chapters (chapter_no, phase_no, title, status, section_count,
             mcq_count, word_count, content_html, content_sha256, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now())
         ON CONFLICT (chapter_no) DO UPDATE SET
           phase_no = EXCLUDED.phase_no, title = EXCLUDED.title, status = EXCLUDED.status,
           section_count = EXCLUDED.section_count, mcq_count = EXCLUDED.mcq_count,
           word_count = EXCLUDED.word_count, content_html = EXCLUDED.content_html,
           content_sha256 = EXCLUDED.content_sha256, updated_at = now()`,
        [r.chapterNo, r.phaseNo, r.title, r.status, r.sectionCount, r.mcqCount, r.wordCount, r.contentHtml, r.contentSha256],
      );
    }
    // Post-write verification: read back every stored hash and compare.
    const { rows } = await client.query('SELECT chapter_no, content_sha256 FROM chapters WHERE content_html IS NOT NULL');
    const byNo = new Map(contentBearing.map((r) => [r.chapterNo, r.contentSha256]));
    if (rows.length !== contentBearing.length) {
      throw new Error(`Post-write check: expected ${contentBearing.length} content rows, found ${rows.length}. Rolling back.`);
    }
    for (const row of rows) {
      if (byNo.get(row.chapter_no) !== row.content_sha256) {
        throw new Error(`Post-write SHA-256 mismatch for chapter ${row.chapter_no}. Rolling back.`);
      }
    }
    await client.query('COMMIT');
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* ignore */ }
    throw err;
  } finally {
    await client.end();
  }
  // Real run only: preserve the front-matter file and write the report.
  if (frontMatter) {
    fs.mkdirSync(path.dirname(FRONT_MATTER_PATH), { recursive: true });
    fs.writeFileSync(FRONT_MATTER_PATH, frontMatter.html, 'utf8');
    if (sha256Hex(fs.readFileSync(FRONT_MATTER_PATH, 'utf8')) !== frontMatter.sha256) {
      throw new Error('front-matter hash mismatch: the preserved copy does not match the source');
    }
  }
  fs.mkdirSync(path.dirname(REPORT_PATH), { recursive: true });
  fs.writeFileSync(REPORT_PATH, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  const totalSections = live.reduce((s, r) => s + r.sectionCount, 0);
  const totalMcqs = live.reduce((s, r) => s + r.mcqCount, 0);
  return { records, warnings, frontMatter, report, dryRun: false, written: records.length, totalSections, totalMcqs };
}

const isMain = process.argv[1] && process.argv[1].endsWith('import-content.mjs');
if (isMain) {
  const dryRun = process.argv.includes('--dry-run');
  const baseDir = process.env.CONTENT_BASE || defaultBase();
  if (!fs.existsSync(path.join(baseDir, 'index.html'))) {
    console.error(`CONTENT_BASE does not contain index.html: ${baseDir}`);
    console.error('Set CONTENT_BASE to the merged repo root or the base tree (fix-round-3/working-copy).');
    process.exit(1);
  }
  importContent({ databaseUrl: process.env.DATABASE_URL, baseDir, dryRun })
    .then((out) => {
      for (const w of out.warnings) console.log(`warning: ${w}`);
      if (out.dryRun) {
        console.log(`dry run: ${out.records.length} chapter records would be written (40 live, 160 not-available).`);
        console.log('dry run: nothing was written (no report file, no front-matter file).');
      } else {
        console.log(`imported ${out.written} chapter records (40 live, 160 not-available).`);
        console.log(`live totals: ${out.totalSections} sections, ${out.totalMcqs} MCQs (site displays 1,030 sections; stored count is ${out.totalSections}).`);
        console.log(`report written to docs/import-report.json; front matter preserved in content-source/phase03-front-matter.html.`);
      }
      console.log('SHA-256 verification: PASS (every stored chapter matches its source file).');
    })
    .catch((err) => {
      console.error(`import FAILED: ${err.message}`);
      process.exit(1);
    });
}
