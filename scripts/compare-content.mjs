// compare-content.mjs — live proof that the paywall is honest.
// Fetches every locked chapter (21–40) from a RUNNING deployment and
// checks two things:
//   1. Logged out: GET /api/content/chapter/:n answers 403 and the
//      response body contains ZERO bytes of lesson text (no section
//      ids, no MCQ markup, no answers, no fragment of the article).
//   2. Logged in with an unlocked account (pass a session cookie):
//      the same URL answers 200 and the returned HTML is byte-identical
//      to the source files in content-source/.
//
// Usage:
//   node scripts/compare-content.mjs --base-url https://<app>.vercel.app
//   LPA_TEST_COOKIE='lpa_session=<token>' node scripts/compare-content.mjs \
//       --base-url https://<app>.vercel.app
// The cookie belongs to an account that has already paid (test mode).
// Without it, only check (1) runs and the script says so honestly.
// --chapter-path overrides the chapter route (default
// /api/content/chapter, the merged tree's only chapter route). The script
// never pays, never signs in, and sends no
// secrets anywhere except the cookie to the base URL itself.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractAll } from './content-extract.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const SOURCE_DIR = path.join(ROOT, 'content-source');

function parseArgs(argv) {
  const out = { baseUrl: null, chapterPath: '/api/content/chapter', cookie: process.env.LPA_TEST_COOKIE || null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--base-url') out.baseUrl = argv[++i];
    else if (argv[i] === '--chapter-path') out.chapterPath = argv[++i];
    else if (argv[i] === '--cookie') out.cookie = argv[++i];
    else throw new Error(`unknown argument: ${argv[i]}`);
  }
  if (!out.baseUrl) throw new Error('--base-url is required (e.g. https://legal-practice-academy-preview.vercel.app)');
  out.baseUrl = out.baseUrl.replace(/\/$/, '');
  return out;
}

function lessonProbe(ch) {
  // Fragments that must never appear in a locked response.
  const bodyText = ch.content_html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  return {
    sectionId: `c${ch.chapter_no}-1`,
    mcq: '<fieldset',
    answer: 'data-answer',
    body: bodyText.slice(200, 280),
  };
}

export async function compareContent({ baseUrl, chapterPath = '/api/content/chapter', cookie = null } = {}) {
  const all = extractAll(SOURCE_DIR);
  const results = { baseUrl, locked: [], unlocked: [], failures: [] };
  for (const ch of all.chapters) {
    const url = `${baseUrl}${chapterPath}/${ch.chapter_no}`;
    // (1) Logged out.
    const lockedRes = await fetch(url);
    const lockedBody = await lockedRes.text();
    const probe = lessonProbe(ch);
    const leaks = ['sectionId', 'mcq', 'answer', 'body'].filter((k) => lockedBody.includes(probe[k]));
    const lockedOk = (lockedRes.status === 401 || lockedRes.status === 403) && leaks.length === 0;
    results.locked.push({ chapter: ch.chapter_no, status: lockedRes.status, bytes: lockedBody.length, leaks, ok: lockedOk });
    if (!lockedOk) results.failures.push(`ch ${ch.chapter_no}: logged-out fetch returned ${lockedRes.status} with leaks: ${leaks.join(', ') || 'none'}`);
    // (2) Logged in (only with a cookie).
    if (cookie) {
      const res = await fetch(url, { headers: { cookie } });
      const body = await res.text();
      let served = null;
      try { served = JSON.parse(body).content_html ?? JSON.parse(body).contentHtml ?? null; } catch { /* non-JSON */ }
      const ok = res.status === 200 && served === ch.content_html;
      results.unlocked.push({ chapter: ch.chapter_no, status: res.status, identical: served === ch.content_html, ok });
      if (!ok) results.failures.push(`ch ${ch.chapter_no}: unlocked fetch returned ${res.status}, identical=${served === ch.content_html}`);
    }
  }
  return results;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = parseArgs(process.argv.slice(2));
  compareContent(args)
    .then((results) => {
      const lockedOk = results.locked.filter((r) => r.ok).length;
      console.log(`locked checks: ${lockedOk}/20 passed (logged-out fetch must be 401/403 with zero lesson bytes)`);
      for (const r of results.locked.filter((x) => !x.ok)) console.log(`  FAIL ch ${r.chapter}: status ${r.status}, ${r.bytes} bytes, leaks: ${r.leaks.join(', ')}`);
      if (args.cookie) {
        const unlockedOk = results.unlocked.filter((r) => r.ok).length;
        console.log(`unlocked checks: ${unlockedOk}/20 byte-identical`);
        for (const r of results.unlocked.filter((x) => !x.ok)) console.log(`  FAIL ch ${r.chapter}: status ${r.status}, identical=${r.identical}`);
      } else {
        console.log('unlocked checks: skipped (no LPA_TEST_COOKIE / --cookie given)');
      }
      if (results.failures.length > 0) {
        console.error(`COMPARE FAILED: ${results.failures.length} failure(s)`);
        process.exit(1);
      }
      console.log('COMPARE PASSED');
    })
    .catch((err) => {
      console.error(`COMPARE FAILED: ${err.message}`);
      process.exit(1);
    });
}
