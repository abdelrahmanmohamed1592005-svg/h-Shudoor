'use strict';
const db = require('../db');
async function audit(req, action, entity, entityId, meta = {}) {
  await db.run('INSERT INTO audit_logs(actor_id, action, entity, entity_id, meta, ip) VALUES (?,?,?,?,?,?)', req?.user?.id ?? null, action, entity ?? null, entityId == null ? null : String(entityId), JSON.stringify(meta), req?.ip ?? null);
}
module.exports = { audit };
