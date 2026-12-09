// GET / PUT /api/me/notes — server-side notes.
// Mirrors localStorage key lpa-notes (one note per chapter per user; the key
// itself is never renamed). Merge rule (Phase 3): the copy with the later
// updated_at wins per chapter — the server stores updated_at on every write
// so the merge can compare. An empty body deletes the note for that chapter.

import { vercelAdapter } from '../_lib/vercel.js';
import { ok, ApiError } from '../_lib/http.js';
import { parseBody, notesPutSchema } from '../_lib/validate.js';
import { requireAuth } from '../_lib/auth.js';
import { checkUserRateLimit } from '../_lib/rate-limit.js';

export async function handle(ctx, req) {
  const method = (req.method || 'GET').toUpperCase();
  const user = await requireAuth(ctx.db, req);
  await checkUserRateLimit(ctx.db, user.id);

  if (method === 'GET') {
    const { rows } = await ctx.db.query(
      'SELECT chapter_no, body, updated_at FROM notes WHERE user_id = $1 ORDER BY chapter_no',
      [user.id],
    );
    return ok({
      notes: rows.map((r) => ({ chapterNo: r.chapter_no, body: r.body, updatedAt: r.updated_at })),
    });
  }

  if (method === 'PUT') {
    const { chapterNo, body } = parseBody(notesPutSchema, req.body);
    if (body.trim() === '') {
      await ctx.db.query('DELETE FROM notes WHERE user_id = $1 AND chapter_no = $2', [user.id, chapterNo]);
      return ok({ chapterNo, body: '', deleted: true });
    }
    const { rows } = await ctx.db.query(
      `INSERT INTO notes (user_id, chapter_no, body, updated_at)
       VALUES ($1, $2, $3, now())
       ON CONFLICT (user_id, chapter_no)
       DO UPDATE SET body = EXCLUDED.body, updated_at = now()
       RETURNING chapter_no, body, updated_at`,
      [user.id, chapterNo, body],
    );
    const r = rows[0];
    return ok({ chapterNo: r.chapter_no, body: r.body, updatedAt: r.updated_at });
  }

  throw new ApiError(405, 'method_not_allowed', 'Use GET or PUT for notes.');
}

export default vercelAdapter(handle);
