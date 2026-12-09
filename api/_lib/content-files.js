// content-files.js — reading lesson text from the static source files.
// Phase 1 rule (ARCHITECTURE.md §6.1): the database stores facts about
// people and money; FILES store lesson words. Chapters 1-20 are served from
// index.html; chapters 21-40 stay in their public JS files until Worker D's
// Phase 2 move (scripts/import-content.mjs + the chapters table).
// Nothing here edits content: extraction is read-only, and the import script
// fails unless the stored text is byte-identical to the source (SHA-256).
// Chapter counts use the Phase 0 audit's method (curriculum-record.md):
// numbered section = id "c{n}-…"; MCQ = <fieldset data-answer="…">.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

export function sha256Hex(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

export function stripTags(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

// Default content base: the repo root, two levels above api/_lib/.
// On Vercel the functions run from the repo root, so index.html sits at
// <root>/index.html. Locally (or in tests) set CONTENT_BASE to the base tree.
export function defaultContentBase() {
  if (process.env.CONTENT_BASE) return process.env.CONTENT_BASE;
  const here = path.dirname(fileURLToPath(import.meta.url)); // api/_lib
  return path.resolve(here, '..', '..');
}

export function readIndexHtml(baseDir = defaultContentBase()) {
  return fs.readFileSync(path.join(baseDir, 'index.html'), 'utf8');
}

// Extract one chapter's <article ... id="chapterN">...</article> from index.html.
// Returns the raw article HTML (byte-exact slice of the file), or null.
export function extractChapterFromIndexHtml(indexHtml, chapterNo) {
  const startRe = new RegExp(`<article[^>]*\\bid=["']chapter${chapterNo}["'][^>]*>`, 'i');
  const m = startRe.exec(indexHtml);
  if (!m) return null;
  const start = m.index;
  const end = indexHtml.indexOf('</article>', start);
  if (end === -1) return null;
  return indexHtml.slice(start, end + '</article>'.length);
}

// Parse the phase03/phase04 content file: it starts with
//   (() => { 'use strict'; const p={...}; ...
// where p is a JS object with "articles" (one big HTML string holding
// <article id="chapterN"> blocks) and "manifest" (claimed counts).
// The object is evaluated as a JS literal in an empty vm context — NOT
// JSON.parse, because the file is valid JS but not valid JSON: it contains
// JS identity escapes such as `\ ` (backslash + space, e.g. in
// `search\ aria-label`) which JSON rejects. Only the object literal is
// evaluated; the rest of the file's code never runs. The file is our own
// first-party repo content, not user input.
export function parsePhaseContentFile(fileText) {
  const marker = 'const p=';
  const start = fileText.indexOf(marker);
  if (start === -1) throw new Error('Phase content file has no "const p=" object.');
  let i = start + marker.length;
  if (fileText[i] !== '{') throw new Error('Phase content object does not start with "{".');
  let depth = 0;
  let inString = false;
  let escaped = false;
  const objStart = i;
  for (; i < fileText.length; i += 1) {
    const ch = fileText[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        const objText = fileText.slice(objStart, i + 1);
        const parsed = vm.runInNewContext(`(${objText})`, Object.create(null), { timeout: 5000 });
        return { ...parsed, raw: objText };
      }
    }
  }
  throw new Error('Phase content object has unbalanced braces.');
}

export function readPhaseContentFile(baseDir, phaseNo) {
  const file = phaseNo === 3 ? 'phase03-content.js' : 'phase04-content.js';
  const text = fs.readFileSync(
    path.join(baseDir, 'civil-practice', `phase-0${phaseNo}`, file),
    'utf8',
  );
  return parsePhaseContentFile(text);
}

// Split the "articles" HTML string into per-chapter article HTML.
export function splitArticles(articlesHtml) {
  const out = new Map();
  const re = /<article[^>]*\bid=\\?"chapter(\d+)\\?"[^>]*>/g;
  // The articles string in the phase files uses escaped quotes (\").
  const matches = [...articlesHtml.matchAll(re)];
  for (let k = 0; k < matches.length; k += 1) {
    const n = Number(matches[k][1]);
    const start = matches[k].index;
    const endMarker = '</article>';
    const end = articlesHtml.indexOf(endMarker, start);
    if (end === -1) continue;
    out.set(n, articlesHtml.slice(start, end + endMarker.length));
  }
  return out;
}

export function chapterTitleFromHtml(articleHtml) {
  const m = articleHtml.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  if (!m) return null;
  const text = stripTags(m[1]);
  const cm = text.match(/Chapter\s+\d+\s*:\s*(.*)/i);
  let title = (cm ? cm[1] : text).trim();
  // One title rule for the merged tree: Phase 4 heads are
  // "Chapter N: English title (Punjabi subtitle)" — the stored title is
  // the English title, matching the curriculum record, the phase-meta
  // files and scripts/content-extract.mjs chapterMeta(). The full
  // bilingual heading stays inside the served content_html (byte-identical).
  const paren = title.indexOf(' (');
  if (paren !== -1) title = title.slice(0, paren).trim();
  return title || null;
}

export function countChapterStats(articleHtml, chapterNo) {
  // Numbered section = id "c{n}-<digits>" (Phase 0 audit method), EXCEPT
  // the Phase 2 completion machinery, which the audit does NOT count as
  // teaching sections (curriculum-record.md, Phase 2: "260 numbered ids
  // (250 teaching + reports/capstone)"):
  //   - ch. 11-19 section 26: "Chapter N Execution & Completion Report"
  //   - ch. 20 section 26: "PHASE 2 COMPREHENSIVE PRACTICAL ASSESSMENT"
  //   - ch. 20 section 27: "CHAPTER 20 COMPLETION & PHASE 2 MASTER ACCEPTANCE REPORT"
  // Those 11 sections are excluded by heading. Every other numbered section
  // counts — including ch. 30 s26 (Phase 3 final assessment), ch. 31-40
  // s27 (completion checklist) and ch. 40 s26 (source verification register),
  // which the audit DOES count.
  //
  // SECTION-COUNT DEFINITION (one definition, used everywhere — review N1 /
  // verifier FAIL 1). "Stored teaching sections" = 1,031 (260 + 250 + 251
  // + 270), the figure the importer stores and the API serves. It is NOT
  // the raw count of numbered ids (1,042 = 260/261/251/270) and NOT the
  // strict teaching-only count (1,010 = 260/250/250/250, which also excludes
  // Phase 3's final assessment and Phase 4's report/checklist sections).
  // The 1,031 figure is the operational one: it is what the database holds
  // (sum(section_count) = 1,031). The site's displayed "1,030" is off by
  // one (ch. 30 has 26 sections, not 25). Any document that says "teaching
  // sections" without qualification means this 1,031 figure.
  const NON_TEACHING_HEADING = /Execution & Completion Report|Comprehensive Practical Assessment|Master Acceptance Report/i;
  const sectionRe = new RegExp(`<section[^>]*id=["']c${chapterNo}-(\\d+)["'][^>]*>`, 'g');
  const starts = [...articleHtml.matchAll(sectionRe)];
  let sections = 0;
  for (let k = 0; k < starts.length; k += 1) {
    const blockStart = starts[k].index + starts[k][0].length;
    const blockEnd = k + 1 < starts.length ? starts[k + 1].index : articleHtml.length;
    const block = articleHtml.slice(blockStart, Math.min(blockEnd, blockStart + 800));
    const h = block.match(/<h2[^>]*>([\s\S]*?)<\/h2>/i);
    const heading = h ? stripTags(h[1]) : '';
    if (!NON_TEACHING_HEADING.test(heading)) sections += 1;
  }
  const mcqs = (articleHtml.match(/<fieldset[^>]*data-answer=/g) || []).length;
  const words = stripTags(articleHtml).split(/\s+/).filter(Boolean).length;
  return { sectionCount: sections, mcqCount: mcqs, wordCount: words };
}

export function chapterRecordFromHtml(articleHtml, chapterNo, phaseNo) {
  const title = chapterTitleFromHtml(articleHtml);
  const stats = countChapterStats(articleHtml, chapterNo);
  return {
    chapterNo,
    phaseNo,
    title,
    status: 'live',
    ...stats,
    contentHtml: articleHtml,
    contentSha256: sha256Hex(articleHtml),
  };
}

// Roadmap titles for all 200 chapters, parsed from index.html:
// <li>41. Section 9 CPC — jurisdiction of Civil Courts<br/><small …>
export function parseRoadmapTitles(indexHtml) {
  const out = new Map();
  const re = /<li>\s*(\d{1,3})\.\s*([^<]+?)\s*<br\s*\/?>/g;
  for (const m of indexHtml.matchAll(re)) {
    const n = Number(m[1]);
    if (n >= 1 && n <= 200 && !out.has(n)) out.set(n, m[2].trim());
  }
  return out;
}

export function phaseNoForChapter(chapterNo) {
  return Math.ceil(chapterNo / 10);
}
