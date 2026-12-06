'use strict';
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const config = require('../config');

fs.mkdirSync(path.dirname(config.dbFile), { recursive: true });
const db = new Database(config.dbFile);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');
db.pragma('synchronous = NORMAL');

db.exec(fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8'));

/** Run fn inside a transaction (re-entrant safe via better-sqlite3 savepoints). */
db.tx = (fn) => db.transaction(fn)();

module.exports = db;
