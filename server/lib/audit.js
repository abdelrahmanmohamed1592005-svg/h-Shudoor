'use strict';
const db = require('../db');
const ins = db.prepare('INSERT INTO audit_logs(actor_id, action, entity, entity_id, meta, ip) VALUES (?,?,?,?,?,?)');
function audit(req, action, entity, entityId, meta = {}) {
  ins.run(req?.user?.id ?? null, action, entity ?? null, entityId == null ? null : String(entityId),
    JSON.stringify(meta), req?.ip ?? null);
}
module.exports = { audit };
