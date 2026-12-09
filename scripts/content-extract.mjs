// Content extraction for the Phase 2 import (scripts/import-content.mjs).
// Reads the two phase files from content-source/ (byte-identical copies of
// the public files that Phase 2 removes from the site) and splits them
// into per-chapter payloads WITHOUT changing a single byte of lesson text.
//
// The payload files are plain JavaScript: an IIFE holding one object
// literal `p` whose string values are the chapter HTML. This module
// evaluates ONLY that object literal, inside node:vm with an empty
// sandbox, so no code in the file can run anything else.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

export const FRONT_MATTER_MARKER =
  '<details class="section"><summary>Phase 03 original front matter / illustrations</summary>';

export function sha256Hex(s) {
  return createHash('sha256').update(s, 'utf8').digest('hex');
}

// Evaluate the `const p = {...}` object literal from a phase file.
export function loadPhasePayload(filePath) {
  const src = fs.readFileSync(filePath, 'utf8');
  const start = src.indexOf('const p={');
  if (start === -1) throw new Error(`${filePath}: no 'const p={' payload found`);
  const end = src.indexOf('\nconst id=', start);
  if (end === -1) throw new Error(`${filePath}: payload end marker not found`);
  let literal = src.slice(start + 'const p='.length, end);
  literal = literal.replace(/;\s*$/, ''); // trailing semicolon after the object
  const payload = vm.runInNewContext(`(${literal})`, {}, { filename: path.basename(filePath) });
  if (!payload || typeof payload !== 'object' || typeof payload.articles !== 'string') {
    throw new Error(`${filePath}: payload has no 'articles' string`);
  }
  return payload;
}

// Split one phase file's `articles` string into its per-chapter
// <article>...</article> chunks. Joining the chunks reproduces the
// source string byte for byte.
export function splitArticles(articlesHtml) {
  const parts = [...articlesHtml.matchAll(/<article\b[\s\S]*?<\/article>/g)].map((m) => m[0]);
  if (parts.length === 0) throw new Error('no <article> elements found in payload');
  if (parts.join('') !== articlesHtml) {
    throw new Error('article split is not byte-identical to the source payload');
  }
  return parts;
}

// One word-count definition for the merged tree (review §2 C-4: the
// merged import is P1's script as base). Tags are replaced with a SPACE,
// not removed: text separated only by a tag boundary (e.g.
// `word</p><p>word`) is two words. The Phase 2 version replaced tags with
// the empty string, which joined those words and undercounted chapters
// 21–40 as 93,463 words; the merged count is 104,579. Same rule as
// api/_lib/content-files.js stripTags().
function stripTags(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

// Derive the chapter's metadata from one article chunk. The title comes
// from the <h1>: phase 3 heads are a plain English title; phase 4 heads
// are "Chapter N: English title (Punjabi subtitle)". Counts are counted
// from the payload itself, never copied from a manifest claim.
export function chapterMeta(articleHtml) {
  const idMatch = articleHtml.match(/<article\b[^>]*\bid="chapter(\d+)"/);
  if (!idMatch) throw new Error('payload is not a chapter article (no id="chapterN")');
  const chapterNo = Number(idMatch[1]);
  if (!Number.isInteger(chapterNo) || chapterNo < 21 || chapterNo > 40) {
    throw new Error(`payload is not a chapter article (chapter ${idMatch[1]} out of 21–40)`);
  }
  const h1Match = articleHtml.match(/<h1[^>]*>([\s\S]*?)<\/h1>/);
  if (!h1Match) throw new Error(`chapter ${chapterNo}: no <h1> found`);
  let title = stripTags(h1Match[1]);
  title = title.replace(/^Chapter \d+:\s*/, '');
  const paren = title.indexOf(' (');
  if (paren !== -1) title = title.slice(0, paren);
  if (!title) throw new Error(`chapter ${chapterNo}: empty title`);
  const sectionCount = (articleHtml.match(/id="c\d+-\d+"/g) || []).length;
  const mcqCount = (articleHtml.match(/<fieldset data-answer/g) || []).length;
  const tableCount = (articleHtml.match(/<table[\s>]/g) || []).length;
  const wordCount = stripTags(articleHtml).split(/\s+/).filter(Boolean).length;
  return {
    chapter_no: chapterNo,
    phase_no: chapterNo <= 30 ? 3 : 4,
    title,
    status: 'live',
    section_count: sectionCount,
    mcq_count: mcqCount,
    table_count: tableCount,
    word_count: wordCount,
    byte_count: Buffer.byteLength(articleHtml, 'utf8'),
    content_html: articleHtml,
    content_sha256: sha256Hex(articleHtml),
  };
}

// Split the phase-3 home section into its public directory part (chapter
// cards + assessment button) and its front-matter block (title pages /
// illustrations / chapter navigator). The split is byte-identical.
export function splitPhase3Section(phase3Html) {
  const at = phase3Html.indexOf(FRONT_MATTER_MARKER);
  if (at === -1) throw new Error('phase-3 section has no front-matter marker');
  return {
    directory_html: phase3Html.slice(0, at),
    front_matter_html: phase3Html.slice(at),
  };
}

// Extract everything the import needs from both source files.
export function extractAll(sourceDir) {
  const p3Path = path.join(sourceDir, 'phase03-content.js');
  const p4Path = path.join(sourceDir, 'phase04-content.js');
  const p3 = loadPhasePayload(p3Path);
  const p4 = loadPhasePayload(p4Path);
  const chapters = [
    ...splitArticles(p3.articles).map(chapterMeta),
    ...splitArticles(p4.articles).map(chapterMeta),
  ].sort((a, b) => a.chapter_no - b.chapter_no);
  if (chapters.length !== 20) throw new Error(`expected 20 chapters, got ${chapters.length}`);
  const numbers = chapters.map((c) => c.chapter_no);
  for (let n = 21; n <= 40; n++) {
    if (!numbers.includes(n)) throw new Error(`chapter ${n} missing from the import`);
  }
  const { directory_html, front_matter_html } = splitPhase3Section(p3.phase3);
  return {
    chapters,
    phase3: {
      directory_html,
      front_matter_html,
      front_matter_sha256: sha256Hex(front_matter_html),
      css: p3.css,
      nav_html: p3.nav,
      road_html: p3.road,
    },
    phase4: {
      cards_html: p4.cards,
      options_html: p4.options,
      road_html: p4.road,
      count: p4.count,
    },
    source_manifest: {
      phase03: p3.manifest,
      phase04_count: p4.count,
    },
    source_sha256: {
      phase03: sha256Hex(fs.readFileSync(p3Path, 'utf8')),
      phase04: sha256Hex(fs.readFileSync(p4Path, 'utf8')),
    },
  };
}
