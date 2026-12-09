// backup.js — daily logical backup (ARCHITECTURE.md §9.10).
// A serverless function has no pg_dump binary, so the backup is a COPY-style
// export in pure Node: every table is read with SELECT * and serialised to
// JSON, gzipped, and uploaded to Vercel Blob. The upload uses the published
// @vercel/blob SDK (a documented exception to the "exactly 4 dependencies"
// rule — see README.md; the reviewer's B3 ruling allowed exactly this).
// The Phase 1 raw-REST upload is GONE: it put to blob.vercel.sh, which is
// not the Blob API host (the SDK puts to vercel.com/api/blob), so no backup
// could ever succeed with a token set.
// If BLOB_READ_WRITE_TOKEN is unset, runBackup FAILS LOUDLY — it never
// writes to the function's ephemeral disk, because that file would be
// discarded after the invocation and the owner would wrongly believe a
// backup exists (review B3c). There is no local-file fallback anywhere.
// A backup that has never been restored is not a backup: scripts/restore.mjs
// restores a backup file, and the Phase 5 drill proves it.
// NOT VERIFIED live: no real Blob upload has been attempted yet (no Blob
// store/token exists); the upload path is covered by unit tests with a fake
// SDK put. A real file in the real Blob store is still outstanding.

import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { put as sdkPut } from '@vercel/blob';

const gzip = promisify(zlib.gzip);

export const BACKUP_TABLES = [
  'users',
  'sessions',
  'products',
  'orders',
  'payments',
  'unlocks',
  'progress',
  'bookmarks',
  'notes',
  'study_stats',
  'chapters',
  'password_resets',
  'login_attempts',
  'audit_log',
  'rate_limits',
  'schema_migrations',
];

export async function exportDatabase(db, tables = BACKUP_TABLES) {
  // N9: the table list is an allowlist, not caller input. A caller that
  // passes an unknown table fails loudly instead of interpolating it.
  for (const table of tables) {
    if (!BACKUP_TABLES.includes(table)) {
      throw new Error(`Refusing to export unknown table: ${table}`);
    }
  }
  const exportedAt = new Date().toISOString();
  const data = { exportedAt, tables: {}, rowCounts: {} };
  for (const table of tables) {
    const { rows } = await db.query(`SELECT * FROM ${table}`);
    data.tables[table] = rows;
    data.rowCounts[table] = rows.length;
  }
  const json = JSON.stringify(data);
  const gzipped = await gzip(json);
  return { exportedAt, rowCounts: data.rowCounts, json, gzipped };
}

export function backupFileName(exportedAt) {
  const stamp = exportedAt.replace(/[:.]/g, '-');
  return `lpa-backup-${stamp}.json.gz`;
}

// Upload via the @vercel/blob SDK. `put` is injectable so tests can prove
// the call (pathname, token, access) without touching the live service.
export async function uploadToBlob({ fileName, gzipped, token, put = sdkPut }) {
  const uploaded = await put(fileName, gzipped, {
    access: 'public',
    contentType: 'application/gzip',
    token,
  });
  if (!uploaded || !uploaded.url) throw new Error('Vercel Blob upload failed: no URL returned.');
  return uploaded;
}

export async function runBackup(db, { blobToken = process.env.BLOB_READ_WRITE_TOKEN, put } = {}) {
  if (!blobToken) {
    throw new Error(
      'BLOB_READ_WRITE_TOKEN is not set — refusing to back up. ' +
        'A backup written to the function\'s local disk would be discarded when the invocation ends, ' +
        'so there is no local fallback. Set BLOB_READ_WRITE_TOKEN in Vercel env vars (see RUNBOOK §6).',
    );
  }
  const { exportedAt, rowCounts, gzipped } = await exportDatabase(db);
  const fileName = backupFileName(exportedAt);
  const uploaded = await uploadToBlob({ fileName, gzipped, token: blobToken, put });
  return { exportedAt, rowCounts, fileName, url: uploaded.url, stored: 'vercel-blob' };
}
