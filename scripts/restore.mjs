// restore.mjs — restore a logical backup produced by scripts/backup.mjs.
// Usage: DATABASE_URL=... node scripts/restore.mjs <backup-file.json.gz> [--force]
// The file is a gzipped JSON document: { exportedAt, tables: { name: [rows] } }.
// Restore is transactional per table and REFUSES to run unless --force is
// given, because it TRUNCATES every table first (except schema_migrations,
// which is left alone so the migration history survives).
// This is the Phase 5 restore drill's tool. A backup that has never been
// restored is not a backup.

import fs from 'node:fs';
import zlib from 'node:zlib';
import pg from 'pg';
import { getSslConfig } from '../api/_lib/db.js';
import { BACKUP_TABLES } from '../api/_lib/backup.js';

const RESTORE_ORDER = [...BACKUP_TABLES].filter((t) => t !== 'schema_migrations');

export async function restore({ databaseUrl, filePath, force = false }) {
  if (!databaseUrl) throw new Error('DATABASE_URL is not set.');
  if (!force) {
    throw new Error('Refusing to restore without --force: restore TRUNCATES all tables first.');
  }
  const gzipped = fs.readFileSync(filePath);
  const data = JSON.parse(zlib.gunzipSync(gzipped).toString('utf8'));
  if (!data.tables) throw new Error('Backup file has no "tables" object.');
  const client = new pg.Client({ connectionString: databaseUrl, ssl: getSslConfig(databaseUrl) });
  await client.connect();
  try {
    await client.query('BEGIN');
    for (const table of RESTORE_ORDER) {
      await client.query(`TRUNCATE TABLE ${table} RESTART IDENTITY CASCADE`);
    }
    const restored = {};
    // Restore in dependency order: users first (most tables reference it),
    // then the rest in BACKUP_TABLES order, which already lists users first.
    for (const table of RESTORE_ORDER) {
      const rows = data.tables[table] || [];
      for (const row of rows) {
        const keys = Object.keys(row);
        if (keys.length === 0) continue;
        const placeholders = keys.map((_, i) => `$${i + 1}`).join(', ');
        const columns = keys.map((k) => `"${k}"`).join(', ');
        await client.query(
          `INSERT INTO ${table} (${columns}) VALUES (${placeholders})`,
          keys.map((k) => row[k]),
        );
      }
      restored[table] = rows.length;
    }
    await client.query('COMMIT');
    return { exportedAt: data.exportedAt, restored };
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* ignore */ }
    throw err;
  } finally {
    await client.end();
  }
}

const isMain = process.argv[1] && process.argv[1].endsWith('restore.mjs');
if (isMain) {
  const filePath = process.argv[2];
  const force = process.argv.includes('--force');
  if (!filePath) {
    console.error('Usage: DATABASE_URL=... node scripts/restore.mjs <backup-file.json.gz> [--force]');
    process.exit(1);
  }
  restore({ databaseUrl: process.env.DATABASE_URL, filePath, force })
    .then((out) => {
      console.log(`restored backup exported at ${out.exportedAt}`);
      console.log(`row counts: ${JSON.stringify(out.restored)}`);
    })
    .catch((err) => {
      console.error(`restore FAILED: ${err.message}`);
      process.exit(1);
    });
}
