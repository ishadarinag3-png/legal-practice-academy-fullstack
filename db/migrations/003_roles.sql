-- 003_roles.sql — least-privilege application role (ARCHITECTURE.md §9.8).
-- Verified possible on Neon Free (NV3): roles created with SQL start with
-- minimal privileges and must be granted exactly what they need.
-- This file is applied ONLY when the environment variable LPA_APP_PASSWORD
-- is set; scripts/migrate.mjs substitutes the __LPA_APP_PASSWORD__
-- placeholder from that variable and refuses to run this file without it.
-- The password value never appears in this file or in git.
-- Run as the owner (migration) role. The API connects as lpa_app at runtime.
-- If this file is skipped, the API runs as the owner role and the gap must be
-- recorded honestly (see README.md) — it is not hidden.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'lpa_app') THEN
    CREATE ROLE lpa_app LOGIN PASSWORD '__LPA_APP_PASSWORD__';
  ELSE
    ALTER ROLE lpa_app WITH LOGIN PASSWORD '__LPA_APP_PASSWORD__';
  END IF;
END
$$;

REVOKE ALL ON SCHEMA public FROM lpa_app;
GRANT USAGE ON SCHEMA public TO lpa_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON
  users, sessions, products, orders, payments, unlocks,
  progress, bookmarks, notes, study_stats, chapters,
  password_resets, login_attempts, audit_log, rate_limits
  TO lpa_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO lpa_app;
-- Future tables created by later migrations get the same grants:
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO lpa_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO lpa_app;
-- The app role must never change the schema at runtime:
REVOKE CREATE ON SCHEMA public FROM lpa_app;
