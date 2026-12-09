// migrate.mjs — apply db/migrations/*.sql in filename order.
// Usage: DATABASE_URL=... node scripts/migrate.mjs [--dry-run]
//   DATABASE_URL must be set (pooled Neon string for production; a local
//   Postgres URL for dev). Migrations are recorded in schema_migrations;
//   re-running is a no-op for already-applied files. Never edit a migration
//   after it has been applied — write a new numbered file instead.
//   003_roles.sql is applied ONLY when LPA_APP_PASSWORD is set; otherwise it
//   is skipped with a warning (the API then runs as the owner role — see
//   README.md "Known gap: least-privilege role").

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { splitSqlStatements, getSslConfig } from '../api/_lib/db.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.join(here, '..', 'db', 'migrations');

export async function listMigrations(dir = MIGRATIONS_DIR) {
  // Up-migrations only: *_down.sql files are dev-only rollback scripts and
  // are never applied by this runner.
  return fs
    .readdirSync(dir)
    .filter((f) => /^\d+_.*\.sql$/.test(f) && !f.includes('_down.sql'))
    .sort();
}

export async function migrate({ databaseUrl, dryRun = false, lpaAppPassword = process.env.LPA_APP_PASSWORD } = {}) {
  if (!databaseUrl) throw new Error('DATABASE_URL is not set.');
  const files = await listMigrations();
  const client = new pg.Client({ connectionString: databaseUrl, ssl: getSslConfig(databaseUrl) });
  await client.connect();
  try {
    await client.query(
      `CREATE TABLE IF NOT EXISTS schema_migrations (
         version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`,
    );
    const applied = new Set(
      (await client.query('SELECT version FROM schema_migrations')).rows.map((r) => r.version),
    );
    const results = [];
    for (const file of files) {
      if (applied.has(file)) {
        results.push({ file, status: 'already-applied' });
        continue;
      }
      let sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
      if (file === '003_roles.sql') {
        if (!lpaAppPassword) {
          results.push({ file, status: 'skipped-no-lpa-app-password' });
          continue;
        }
        if (sql.includes('__LPA_APP_PASSWORD__') === false) {
          throw new Error('003_roles.sql is missing its password placeholder; refusing to run it.');
        }
        sql = sql.split('__LPA_APP_PASSWORD__').join(lpaAppPassword.replaceAll("'", "''"));
      }
      if (dryRun) {
        results.push({ file, status: 'would-apply' });
        continue;
      }
      const statements = splitSqlStatements(sql);
      await client.query('BEGIN');
      try {
        for (const stmt of statements) await client.query(stmt);
        await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [file]);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        // N14: 003_roles.sql needs a superuser/owner role (it creates and
        // alters the lpa_app role). A non-superuser run fails with a raw
        // "permission denied to alter role" — say so plainly instead.
        if (file === '003_roles.sql' && /permission denied/i.test(err.message)) {
          throw new Error(
            `Migration 003_roles.sql failed: ${err.message} — 003 creates/alters the lpa_app role and must run as a superuser/owner role (see RUNBOOK §5). The API runs as the owner role until 003 is applied.`,
          );
        }
        throw new Error(`Migration ${file} failed: ${err.message}`);
      }
      results.push({ file, status: 'applied' });
    }
    return results;
  } finally {
    await client.end();
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(here, 'migrate.mjs');
if (isMain) {
  const dryRun = process.argv.includes('--dry-run');
  migrate({ databaseUrl: process.env.DATABASE_URL, dryRun })
    .then((results) => {
      for (const r of results) console.log(`${r.status.padEnd(28)} ${r.file}`);
      const skipped = results.filter((r) => r.status === 'skipped-no-lpa-app-password');
      if (skipped.length > 0) {
        console.log('NOTE: 003_roles.sql was skipped because LPA_APP_PASSWORD is not set.');
        console.log('The API will run as the owner role until it is applied. See README.md.');
      }
    })
    .catch((err) => {
      console.error(err.message);
      process.exit(1);
    });
}
