-- 004_bookmarks_nullable_section.sql — Phase 3 (Worker B, progress sync).
--
-- Chapter-level bookmarks have no section: the browser's local list
-- (lpa-bookmarks) stores them as { chapter, section: null }. The 001
-- schema made bookmarks.section_id NOT NULL with a PRIMARY KEY over
-- (user_id, chapter_no, section_id), so the server could not store a
-- chapter-level bookmark at all — the sync would have had to silently
-- drop it. This migration makes section_id nullable and replaces the
-- primary key with a unique index that treats NULL as a value
-- (NULLS NOT DISTINCT, Postgres 15+; local is 16, Neon is 16/17), so
-- one user still has at most one chapter-level bookmark per chapter.
-- (The NULLS NOT DISTINCT clause goes after the column list, per the
-- Postgres 15+ CREATE INDEX syntax; it is not a per-column option.)
-- The ON CONFLICT (user_id, chapter_no, section_id) clause in
-- api/me/bookmarks.js keeps working: the arbiter is now this unique
-- index. The DELETE in the same handler was changed to match NULL
-- explicitly (`section_id = $3 OR (section_id IS NULL AND $3 IS NULL)`)
-- because `= NULL` never matches in SQL.
--
-- Idempotent: safe to re-run (IF NOT EXISTS / DROP CONSTRAINT IF
-- EXISTS). Never edit this file after it has been applied — write a new
-- numbered migration instead.

ALTER TABLE bookmarks DROP CONSTRAINT IF EXISTS bookmarks_pkey;
ALTER TABLE bookmarks ALTER COLUMN section_id DROP NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_bookmarks_user_chapter_section_unique
  ON bookmarks (user_id, chapter_no, section_id) NULLS NOT DISTINCT;
