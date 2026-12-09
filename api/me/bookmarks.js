// GET / POST / DELETE /api/me/bookmarks — server-side bookmarks.
// Mirrors localStorage key lpa-bookmarks (union merge in Phase 3; the key
// itself is never renamed). One bookmark = one (chapter, section) pair;
// sectionId is NULL for a chapter-level bookmark ("Bookmark chapter").
// Migration 004 made section_id nullable with a unique index using
// NULLS NOT DISTINCT, so one user has at most one chapter-level bookmark
// per chapter. The DELETE matches NULL explicitly: `section_id = $3`
// never matches a NULL in SQL.

import { vercelAdapter } from '../_lib/vercel.js';
import { ok, ApiError } from '../_lib/http.js';
import { parseBody, bookmarksPostSchema, bookmarksDeleteSchema } from '../_lib/validate.js';
import { requireAuth } from '../_lib/auth.js';
import { checkUserRateLimit } from '../_lib/rate-limit.js';

export async function handle(ctx, req) {
  const method = (req.method || 'GET').toUpperCase();
  const user = await requireAuth(ctx.db, req);
  await checkUserRateLimit(ctx.db, user.id);

  if (method === 'GET') {
    const { rows } = await ctx.db.query(
      'SELECT chapter_no, section_id, created_at FROM bookmarks WHERE user_id = $1 ORDER BY created_at',
      [user.id],
    );
    return ok({
      bookmarks: rows.map((r) => ({ chapterNo: r.chapter_no, sectionId: r.section_id, createdAt: r.created_at })),
    });
  }

  if (method === 'POST') {
    const { chapterNo, sectionId } = parseBody(bookmarksPostSchema, req.body);
    await ctx.db.query(
      `INSERT INTO bookmarks (user_id, chapter_no, section_id) VALUES ($1, $2, $3)
       ON CONFLICT (user_id, chapter_no, section_id) DO NOTHING`,
      [user.id, chapterNo, sectionId],
    );
    return ok({ bookmarked: true, chapterNo, sectionId }, 201);
  }

  if (method === 'DELETE') {
    const { chapterNo, sectionId } = parseBody(bookmarksDeleteSchema, req.body);
    await ctx.db.query(
      `DELETE FROM bookmarks WHERE user_id = $1 AND chapter_no = $2
       AND (section_id = $3 OR (section_id IS NULL AND $3 IS NULL))`,
      [user.id, chapterNo, sectionId],
    );
    return ok({ bookmarked: false, chapterNo, sectionId });
  }

  throw new ApiError(405, 'method_not_allowed', 'Use GET, POST or DELETE for bookmarks.');
}

export default vercelAdapter(handle);
