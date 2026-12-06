'use strict';
const db = require('../db');
/**
 * Who did what, to whom, from where. `meta.user_id` (or a 'user' entity) names the employee affected,
 * so every action on a person can be listed for that person.
 */
async function audit(req, action, entity, entityId, meta = {}) {
  const target = meta?.user_id ?? (entity === 'user' ? entityId : null);
  await db.run('INSERT INTO audit_logs(actor_id, action, entity, entity_id, meta, ip, target_user_id) VALUES (?,?,?,?,?,?,?)', req?.user?.id ?? null, action, entity ?? null, entityId == null ? null : String(entityId), JSON.stringify(meta), req?.ip ?? null, target == null ? null : Number(target) || null);
}
module.exports = { audit };
