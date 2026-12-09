// GET /api/admin/content — phases/chapters overview (Phase 3, Worker A).
// Owner and admin roles. READ-ONLY: content editing is NOT in Phase 3 —
// lesson text changes stay a git change, reviewed like today
// (ARCHITECTURE.md §6.2). This endpoint only reports counts: what is free
// (chapters 1–20), what is locked behind the paywall (21–40) and what is
// not yet written (41–200), plus any draft rows. Rows missing from the
// chapters table are synthesised honestly, exactly like
// GET /api/content/index does — the overview works before any import.
// Not audit-logged (see api/_lib/admin.js). Rate limit: 100/min per user.

import { vercelAdapter } from '../_lib/vercel.js';
import { ok, ApiError } from '../_lib/http.js';
import { requireAdmin } from '../_lib/admin.js';

export async function handle(ctx, req) {
  if ((req.method || 'GET').toUpperCase() !== 'GET') {
    throw new ApiError(405, 'method_not_allowed', 'Use GET for the content overview.');
  }
  await requireAdmin(ctx, req, ['owner', 'admin']);
  const { rows } = await ctx.db.query(
    `SELECT chapter_no, phase_no, title, status, section_count, mcq_count, word_count
     FROM chapters ORDER BY chapter_no ASC`,
  );
  const byNo = new Map(rows.map((r) => [Number(r.chapter_no), r]));
  const phases = [];
  for (let p = 1; p <= 20; p++) {
    phases.push({
      phase_no: p, chapters: 0, free: 0, locked: 0, notAvailable: 0, draft: 0,
      sections: 0, mcqs: 0,
    });
  }
  const totals = { chapters: 200, free: 0, locked: 0, notAvailable: 0, draft: 0, sections: 0, mcqs: 0 };
  for (let n = 1; n <= 200; n++) {
    const row = byNo.get(n);
    const phaseNo = row?.phase_no ?? (n <= 10 ? 1 : n <= 20 ? 2 : Math.ceil(n / 10));
    const status = row?.status ?? (n <= 20 ? 'live' : 'not-available');
    const bucket = status === 'draft' ? 'draft' : n <= 20 ? 'free' : n <= 40 ? 'locked' : 'notAvailable';
    const phase = phases[phaseNo - 1];
    phase.chapters += 1;
    phase[bucket] += 1;
    phase.sections += row?.section_count ?? 0;
    phase.mcqs += row?.mcq_count ?? 0;
    totals[bucket] += 1;
    totals.sections += row?.section_count ?? 0;
    totals.mcqs += row?.mcq_count ?? 0;
  }
  return ok({ totals, phases });
}

export default vercelAdapter(handle);
