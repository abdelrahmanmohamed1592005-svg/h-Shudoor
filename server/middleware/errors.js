'use strict';
const db = require('../db');
const config = require('../config');
const { HttpError } = require('../lib/errors');

const logErr = db.prepare('INSERT INTO error_logs(message, stack, method, path, user_id) VALUES (?,?,?,?,?)');

// eslint-disable-next-line no-unused-vars
module.exports = function errorHandler(err, req, res, _next) {
  if (err?.type === 'entity.too.large') err = new HttpError(413, 'too_large', 'Request is too large');
  if (err?.type === 'entity.parse.failed') err = new HttpError(400, 'bad_json', 'Malformed JSON');
  if (err instanceof HttpError) {
    return res.status(err.status).json({ error: err.code, message: err.message, details: err.details });
  }
  if (err?.code === 'SQLITE_CONSTRAINT_UNIQUE') {
    return res.status(409).json({ error: 'duplicate', message: 'A record with these values already exists' });
  }
  if (err?.code?.startsWith?.('SQLITE_CONSTRAINT')) {
    return res.status(400).json({ error: 'constraint', message: 'The data violates a rule' });
  }
  try { logErr.run(String(err?.message || err).slice(0, 2000), String(err?.stack || '').slice(0, 8000), req.method, req.originalUrl.slice(0, 500), req.user?.id ?? null); } catch { /* ignore */ }
  if (!config.isTest) console.error(err);
  res.status(500).json({ error: 'server_error', message: 'Something went wrong. The team has been notified.' });
};
