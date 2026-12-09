-- 004_down.sql — dev-only rollback for 004_bookmarks_nullable_section.sql.
-- NEVER auto-applied (see scripts/migrate.mjs). Restores the pre-004
-- bookmarks shape: section_id NOT NULL again, primary key restored.
-- FAILS if any chapter-level bookmark (section_id IS NULL) exists, so
-- those rows are deleted first — that is data loss by design of a
-- rollback; only run it on a disposable dev database.
DELETE FROM bookmarks WHERE section_id IS NULL;
DROP INDEX IF EXISTS idx_bookmarks_user_chapter_section_unique;
ALTER TABLE bookmarks ALTER COLUMN section_id SET NOT NULL;
ALTER TABLE bookmarks ADD PRIMARY KEY (user_id, chapter_no, section_id);
