// GET /api/content/chapter/:n — the honest paywall's gate (merged tree).
// Review §2 C-1: Phase 2's route, casing and metadata-only rule stand;
// Phase 1's api/content/[n].js (route /api/content/:n, camelCase, serving
// ch. 1–20 HTML from index.html) is DELETED.
//   Chapters 1–20 (Phase 1, free): open to everyone. The API returns
//     metadata only (content_html is null, source 'static') — the static
//     files serve them. The database row (metadata + counts, content_html
//     NULL per ARCHITECTURE.md §6.2) is read when present; a missing row is
//     synthesised honestly, never invented.
//   Chapters 21–40 (Phases 3–4, locked): only after a server-side
//     entitlement check. A locked response carries NO content bytes at
//     all — no title text of the lesson, no section text, no MCQ, no
//     answer. (The chapter TITLE is public metadata; it is served by
//     GET /api/content/index and already appears in the site's roadmap.)
//   Chapters 41–200: not written yet — 404 not_available, honestly.
// Rate limit (B2): 60/min per IP, enforced here with Phase 1's DB-backed
// helper — the Phase 2 hook that was never wired is gone.
// Vercel routing: this file lives at api/content/chapter/[n].js so the
// route is /api/content/chapter/21 (ARCHITECTURE.md §10.2).

import { vercelAdapter } from '../../_lib/vercel.js';
import { ok, ApiError, forbidden, notFound, unauthorized, clientIp } from '../../_lib/http.js';
import { parseParams, chapterNoParamSchema } from '../../_lib/validate.js';
import { getSessionUser, hasUnlock } from '../../_lib/auth.js';
import { checkPublicContentRateLimit } from '../../_lib/rate-limit.js';

const CHAPTER_COLUMNS = 'chapter_no, phase_no, title, status, section_count, mcq_count, word_count, content_html, content_sha256';

export async function handle(ctx, req) {
  if ((req.method || 'GET').toUpperCase() !== 'GET') {
    throw new ApiError(405, 'method_not_allowed', 'Use GET for a chapter.');
  }
  await checkPublicContentRateLimit(ctx.db, clientIp(req));
  const { n } = parseParams(chapterNoParamSchema, {
    n: String(req.query?.n ?? req.params?.n ?? ''),
  });
  if (n >= 41) {
    throw notFound('This chapter has not been written yet. Phases 5–20 are outline only.', 'not_available');
  }

  if (n <= 20) {
    // Free chapters are served by the static files. The API only confirms
    // they are open; content_html stays null on purpose.
    const { rows } = await ctx.db.query(
      `SELECT ${CHAPTER_COLUMNS} FROM chapters WHERE chapter_no = $1`,
      [n],
    );
    const row = rows[0];
    return ok({
      chapter_no: n,
      phase_no: row?.phase_no ?? (n <= 10 ? 1 : 2),
      title: row?.title ?? null,
      status: 'live',
      section_count: row?.section_count ?? null,
      mcq_count: row?.mcq_count ?? null,
      word_count: row?.word_count ?? null,
      content_sha256: null,
      content_html: null,
      source: 'static',
    });
  }

  // Chapters 21–40: entitlement is decided on the server, from the
  // database, on every request. The browser is never trusted.
  const user = await getSessionUser(ctx.db, req);
  if (!user) throw unauthorized('Sign in to read this chapter.', 'unauthorized');
  if (!(await hasUnlock(ctx.db, user.id))) {
    throw forbidden('This chapter is locked. ₹999 unlocks all phases 2–20.', 'locked');
  }
  const { rows } = await ctx.db.query(
    `SELECT ${CHAPTER_COLUMNS} FROM chapters WHERE chapter_no = $1`,
    [n],
  );
  const row = rows[0];
  if (!row || row.content_html == null) {
    // 503, not 500: the content exists, it just has not been moved to
    // the server yet (the import). Same code the Phase 1 endpoint used,
    // so the client sees one contract.
    throw new ApiError(
      503,
      'content_not_imported',
      'This chapter has been unlocked for you, but its text has not been moved to the server yet. Please try again later.',
    );
  }
  return ok({
    chapter_no: row.chapter_no,
    phase_no: row.phase_no,
    title: row.title,
    status: row.status,
    section_count: row.section_count,
    mcq_count: row.mcq_count,
    word_count: row.word_count,
    content_sha256: row.content_sha256,
    content_html: row.content_html,
    source: 'database',
  });
}

export default vercelAdapter(handle);
