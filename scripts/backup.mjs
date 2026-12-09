// backup.mjs — CLI wrapper for the daily logical backup (api/_lib/backup.js).
// Usage: DATABASE_URL=... BLOB_READ_WRITE_TOKEN=... node scripts/backup.mjs
// The .gz file goes to Vercel Blob via the @vercel/blob SDK. Without
// BLOB_READ_WRITE_TOKEN the backup FAILS LOUDLY — there is no local-file
// fallback (review B3). Triggered in production by Vercel Cron
// (GET /api/admin/backup, once/day at 02:00 UTC).

import pg from 'pg';
import { dbFromPool, getSslConfig } from '../api/_lib/db.js';
import { runBackup } from '../api/_lib/backup.js';

export async function backup({ databaseUrl } = {}) {
  if (!databaseUrl) throw new Error('DATABASE_URL is not set.');
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 1, ssl: getSslConfig(databaseUrl) });
  try {
    return await runBackup(dbFromPool(pool));
  } finally {
    await pool.end();
  }
}

const isMain = process.argv[1] && process.argv[1].endsWith('backup.mjs');
if (isMain) {
  backup({ databaseUrl: process.env.DATABASE_URL })
    .then((result) => {
      console.log(`backup: ${result.fileName} (${result.stored})`);
      console.log(`row counts: ${JSON.stringify(result.rowCounts)}`);
      if (result.url) console.log(`url: ${result.url}`);
    })
    .catch((err) => {
      console.error(`backup FAILED: ${err.message}`);
      process.exit(1);
    });
}
