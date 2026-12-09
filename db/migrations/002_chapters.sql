-- 002_chapters.sql — chapters table (ARCHITECTURE.md §6.2).
-- Metadata for all 200 chapters; lesson text (content_html) only for locked
-- chapters served through the API. Chapters 1-20 keep content_html NULL in
-- Phase 1 because the static files serve them; the import script
-- (scripts/import-content.mjs) fills content_html + content_sha256 for
-- chapters 21-40 in Phase 2, and metadata for all 200 from Phase 1.
-- content_sha256 proves the stored text is byte-identical to the source file.
-- Apply with scripts/migrate.mjs. Never edit after applying.

CREATE TABLE IF NOT EXISTS chapters (
  chapter_no integer PRIMARY KEY CHECK (chapter_no BETWEEN 1 AND 200),
  phase_no integer NOT NULL CHECK (phase_no BETWEEN 1 AND 20),
  title text,
  status text NOT NULL DEFAULT 'not-available'
    CHECK (status IN ('live', 'draft', 'not-available')),
  section_count integer NOT NULL DEFAULT 0 CHECK (section_count >= 0),
  mcq_count integer NOT NULL DEFAULT 0 CHECK (mcq_count >= 0),
  word_count integer NOT NULL DEFAULT 0 CHECK (word_count >= 0),
  content_html text,
  content_sha256 text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chapters_sha_requires_content
    CHECK (content_sha256 IS NULL OR content_html IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_chapters_phase_status ON chapters (phase_no, status);
