-- 003_down.sql — DEV ONLY. Drops the least-privilege app role.
-- Sessions connected as lpa_app must be closed first.
DROP ROLE IF EXISTS lpa_app;
