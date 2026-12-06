'use strict';
const db = require('../db');
const ins = db.prepare('INSERT INTO notifications(user_id, title, body, link) VALUES (?,?,?,?)');
function notify(userId, title, body = null, link = null) {
  if (userId) ins.run(userId, String(title).slice(0, 200), body ? String(body).slice(0, 1000) : null, link);
}
module.exports = { notify };
