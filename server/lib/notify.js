'use strict';
const db = require('../db');
async function notify(userId, title, body = null, link = null) {
  if (userId) await db.run('INSERT INTO notifications(user_id, title, body, link) VALUES (?,?,?,?)', userId, String(title).slice(0, 200), body ? String(body).slice(0, 1000) : null, link);
}
module.exports = { notify };
