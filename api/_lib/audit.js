// audit.js — append-only audit log (ARCHITECTURE.md §9.9).
// Every unlock grant/revoke, refund, admin action and failed signature
// verification writes a row. Nobody edits the audit log through the app.

export async function audit(db, { actorUserId = null, action, targetType = null, targetId = null, detail = {} }) {
  await db.query(
    `INSERT INTO audit_log (actor_user_id, action, target_type, target_id, detail)
     VALUES ($1, $2, $3, $4, $5::jsonb)`,
    [actorUserId, action, targetType, targetId, JSON.stringify(detail)],
  );
}
