// GET /api/content/index — public chapter catalogue for all 200 chapters.
// Review §2 C-1b: Phase 2's synthesis stands (all 200 rows: 1–20 live,
// 41–200 not-available, title null) plus Phase 1's rate limit (60/min/IP).
// Phase 1's index (only DB rows + {imported} flag; empty before the first
// import) is removed — the `imported` flag is dropped because synthesis
// makes it redundant. Metadata only (title, phase, status, counts). NEVER
// lesson text: the response contains no content_html, no sections, no MCQs,
// no answers.

import { vercelAdapter } from '../_lib/vercel.js';
import { ok, ApiError, clientIp } from '../_lib/http.js';
import { checkPublicContentRateLimit } from '../_lib/rate-limit.js';

export async function handle(ctx, req) {
  if ((req.method || 'GET').toUpperCase() !== 'GET') {
    throw new ApiError(405, 'method_not_allowed', 'Use GET for the content index.');
  }
  await checkPublicContentRateLimit(ctx.db, clientIp(req));
  const { rows } = await ctx.db.query(
    `SELECT chapter_no, phase_no, title, status, section_count, mcq_count, word_count
     FROM chapters ORDER BY chapter_no ASC`,
  );
  const byNo = new Map(rows.map((r) => [Number(r.chapter_no), r]));
  const chapters = [];
  for (let n = 1; n <= 200; n++) {
    const row = byNo.get(n);
    if (row) {
      chapters.push({
        chapter_no: n,
        phase_no: Number(row.phase_no),
        title: row.title ?? null,
        status: row.status,
        section_count: row.section_count ?? null,
        mcq_count: row.mcq_count ?? null,
        word_count: row.word_count ?? null,
        requires_unlock: n >= 21,
      });
    } else if (n <= 20) {
      chapters.push({
        chapter_no: n, phase_no: n <= 10 ? 1 : 2, title: null, status: 'live',
        section_count: null, mcq_count: null, word_count: null, requires_unlock: false,
      });
    } else {
      chapters.push({
        chapter_no: n, phase_no: Math.ceil(n / 10), title: null, status: 'not-available',
        section_count: null, mcq_count: null, word_count: null, requires_unlock: true,
      });
    }
  }
  return ok({ chapters });
}

export default vercelAdapter(handle);
