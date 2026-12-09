// GET /api/health — liveness + database reachability for uptime checks.
// Returns { ok: true, db: "up" | "down" | "not-configured" }.
// Never returns 500 for a down database: the point of the endpoint is to
// report that state.

import { vercelAdapter } from './_lib/vercel.js';
import { ok } from './_lib/http.js';

export async function handle(ctx) {
  let db = 'not-configured';
  if (ctx.config.databaseUrl) {
    try {
      const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 3000));
      await Promise.race([ctx.db.query('SELECT 1'), timeout]);
      db = 'up';
    } catch {
      db = 'down';
    }
  }
  return ok({ ok: true, db });
}

export default vercelAdapter(handle);
