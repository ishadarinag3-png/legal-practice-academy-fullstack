// /api/admin/backup — trigger the daily logical backup on demand.
// Owner role only (POST, from the dashboard), OR a Vercel Cron call
// carrying the CRON_SECRET bearer token.
// B3 fix — the cron method: Vercel Cron Jobs invoke their path with an
// HTTP GET, so this endpoint accepts GET from the cron (and POST from the
// owner). The Phase 1 handler rejected everything except POST (405), so
// the scheduled 02:00 UTC run could never succeed. GET is cron-only:
// a GET without the CRON_SECRET bearer token is 401, never a backup.
// The backup itself uploads to Vercel Blob via the @vercel/blob SDK and
// FAILS LOUDLY without BLOB_READ_WRITE_TOKEN — there is no local-file
// fallback (see api/_lib/backup.js). Vercel Hobby cron runs at most once
// a day, which is exactly the backup cadence in ARCHITECTURE.md §9.10.

import { vercelAdapter } from '../_lib/vercel.js';
import { ok, checkOrigin, ApiError } from '../_lib/http.js';
import { getSessionUser, requireRole } from '../_lib/auth.js';
import { runBackup } from '../_lib/backup.js';
import { audit } from '../_lib/audit.js';

export async function handle(ctx, req) {
  const method = (req.method || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'POST') {
    throw new ApiError(405, 'method_not_allowed', 'Use GET (cron) or POST (owner) to trigger a backup.');
  }
  const cronSecret = process.env.CRON_SECRET;
  const authHeader = req.headers?.authorization || '';
  const isCron = Boolean(cronSecret) && authHeader === `Bearer ${cronSecret}`;
  let actorId = null;
  if (method === 'GET') {
    // Cron path only. A GET without the cron secret is not an owner call.
    if (!isCron) throw new ApiError(401, 'unauthorized', 'Sign in required.');
  } else {
    checkOrigin(ctx, req);
    if (!isCron) {
      const user = await getSessionUser(ctx.db, req);
      if (!user) throw new ApiError(401, 'unauthorized', 'Sign in required.');
      requireRole(user, ['owner']);
      actorId = user.id;
    }
  }
  const result = await runBackup(ctx.db, { put: ctx.blobPut });
  await audit(ctx.db, {
    actorUserId: actorId,
    action: 'admin.backup',
    targetType: 'backup',
    targetId: result.fileName,
    detail: { stored: result.stored, rowCounts: result.rowCounts },
  });
  return ok({ backup: result });
}

export default vercelAdapter(handle);
