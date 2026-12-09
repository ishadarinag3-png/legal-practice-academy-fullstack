// GET /api/content/phase/:n — public phase metadata (Phase 3, Worker C).
// Front matter for one phase: the phase title in English and Punjabi (as
// stored — see api/_lib/phase-meta.js; Punjabi is null where no source
// stores one), the 10-chapter list with numbers/titles/status/counts,
// section/MCQ/word-count totals, and free/locked status per the paywall
// rule (Phase 1 free, phases 2–20 need the ₹999 unlock).
//
// Metadata ONLY — exactly like GET /api/content/index: this endpoint
// NEVER carries lesson text (no content_html, no sections, no MCQs, no
// answers), so it needs no session and no entitlement check, and a locked
// phase answers 200 with metadata. The Phase 3 front-matter block
// (title pages / illustrations / chapter navigator) is NOT served here:
// it is locked content (docs/CONTRACT-NOTES.md D-1) and stays in
// content-source/phase03-front-matter.html until a phase-level content
// endpoint for unlocked users exists.
//
// Chapter rows come from the `chapters` table; missing rows are
// synthesised exactly as the index does (ch. 1–20 live with null counts,
// ch. 41–200 not-available with null counts). Totals sum the chapters
// that have counts; when NO chapter in the phase has counts yet the total
// is null (unknown, not zero).
// Rate limit (public content): 60/min per IP, same as the index/chapter.
// Vercel routing: this file lives at api/content/phase/[n].js so the
// route is /api/content/phase/3.

import { vercelAdapter } from '../../_lib/vercel.js';
import { ok, ApiError, clientIp } from '../../_lib/http.js';
import { parseParams, phaseNoParamSchema } from '../../_lib/validate.js';
import { checkPublicContentRateLimit } from '../../_lib/rate-limit.js';
import { phaseMeta, phaseIsFree } from '../../_lib/phase-meta.js';

const PHASE_COLUMNS = 'chapter_no, phase_no, title, status, section_count, mcq_count, word_count';

function totalOrNull(chapters, field) {
  const known = chapters.map((c) => c[field]).filter((v) => v !== null && v !== undefined);
  if (known.length === 0) return null;
  return known.reduce((a, b) => a + b, 0);
}

export async function handle(ctx, req) {
  if ((req.method || 'GET').toUpperCase() !== 'GET') {
    throw new ApiError(405, 'method_not_allowed', 'Use GET for phase front matter.');
  }
  await checkPublicContentRateLimit(ctx.db, clientIp(req));
  // Strict validation: the whole query/params object is parsed, so an
  // unknown field (e.g. ?n=3&foo=1) is rejected with validation_error.
  const params = { ...(req.query || {}), ...(req.params || {}) };
  params.n = String(params.n ?? '');
  const { n } = parseParams(phaseNoParamSchema, params);

  const meta = phaseMeta(n);
  const { rows } = await ctx.db.query(
    `SELECT ${PHASE_COLUMNS} FROM chapters WHERE phase_no = $1 ORDER BY chapter_no ASC`,
    [n],
  );
  const byNo = new Map(rows.map((r) => [Number(r.chapter_no), r]));
  const chapters = [];
  for (let no = meta.chapter_from; no <= meta.chapter_to; no += 1) {
    const row = byNo.get(no);
    if (row) {
      chapters.push({
        chapter_no: no,
        title: row.title ?? null,
        status: row.status,
        section_count: row.section_count ?? null,
        mcq_count: row.mcq_count ?? null,
        word_count: row.word_count ?? null,
        requires_unlock: no >= 21,
      });
    } else if (no <= 20) {
      chapters.push({
        chapter_no: no, title: null, status: 'live',
        section_count: null, mcq_count: null, word_count: null, requires_unlock: false,
      });
    } else {
      chapters.push({
        chapter_no: no, title: null, status: 'not-available',
        section_count: null, mcq_count: null, word_count: null, requires_unlock: true,
      });
    }
  }
  const liveCount = chapters.filter((c) => c.status === 'live').length;
  const status = liveCount === chapters.length ? 'live' : liveCount === 0 ? 'not-available' : 'partial';
  const free = phaseIsFree(n);
  return ok({
    phase_no: n,
    title_en: meta.title_en,
    title_pa: meta.title_pa,
    chapter_from: meta.chapter_from,
    chapter_to: meta.chapter_to,
    status,
    free,
    requires_unlock: !free,
    section_count: totalOrNull(chapters, 'section_count'),
    mcq_count: totalOrNull(chapters, 'mcq_count'),
    word_count: totalOrNull(chapters, 'word_count'),
    chapters,
  });
}

export default vercelAdapter(handle);
