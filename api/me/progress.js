// GET / PUT /api/me/progress — server-side progress (Phase 1 foundation for
// the Phase 3 sync; ARCHITECTURE.md §7.4).
// Merge rule, stated now so Phase 1 does not paint Phase 3 into a corner:
// completed chapters = UNION of server and browser lists (a PUT only ever
// ADDS chapters, it never removes one the server already knows). Study
// seconds are per-day totals: the client sends SECONDS STUDIED SINCE ITS
// LAST SYNC (a delta) and the server adds them to today's total.
// The browser keeps writing to the same localStorage keys
// (lpa-phase1-preview-v132 etc.); the keys are never renamed.

import { vercelAdapter } from '../_lib/vercel.js';
import { ok, ApiError } from '../_lib/http.js';
import { parseBody, progressPutSchema } from '../_lib/validate.js';
import { requireAuth } from '../_lib/auth.js';
import { checkUserRateLimit } from '../_lib/rate-limit.js';

function todayIso(now) {
  return now.toISOString().slice(0, 10);
}

export async function handle(ctx, req) {
  const method = (req.method || 'GET').toUpperCase();
  const user = await requireAuth(ctx.db, req);
  await checkUserRateLimit(ctx.db, user.id);

  if (method === 'GET') {
    const { rows } = await ctx.db.query(
      'SELECT chapter_no FROM progress WHERE user_id = $1 AND completed = true ORDER BY chapter_no',
      [user.id],
    );
    const stats = await ctx.db.query(
      'SELECT day, seconds_studied FROM study_stats WHERE user_id = $1 ORDER BY day',
      [user.id],
    );
    return ok({
      completedChapters: rows.map((r) => r.chapter_no),
      studySecondsByDay: Object.fromEntries(stats.rows.map((r) => [r.day, r.seconds_studied])),
    });
  }

  if (method === 'PUT') {
    const { completedChapters, studySeconds } = parseBody(progressPutSchema, req.body);
    await ctx.db.transaction(async (tx) => {
      for (const chapterNo of completedChapters) {
        await tx.query(
          `INSERT INTO progress (user_id, chapter_no, completed, completed_at)
           VALUES ($1, $2, true, now())
           ON CONFLICT (user_id, chapter_no)
           DO UPDATE SET completed = true, completed_at = COALESCE(progress.completed_at, now()), updated_at = now()`,
          [user.id, chapterNo],
        );
      }
      if (studySeconds) {
        const day = todayIso(ctx.now());
        await tx.query(
          `INSERT INTO study_stats (user_id, day, seconds_studied)
           VALUES ($1, $2, $3)
           ON CONFLICT (user_id, day)
           DO UPDATE SET seconds_studied = study_stats.seconds_studied + EXCLUDED.seconds_studied,
                         updated_at = now()`,
          [user.id, day, studySeconds],
        );
      }
    });
    const { rows } = await ctx.db.query(
      'SELECT chapter_no FROM progress WHERE user_id = $1 AND completed = true ORDER BY chapter_no',
      [user.id],
    );
    return ok({ completedChapters: rows.map((r) => r.chapter_no) });
  }

  throw new ApiError(405, 'method_not_allowed', 'Use GET or PUT for progress.');
}

export default vercelAdapter(handle);
