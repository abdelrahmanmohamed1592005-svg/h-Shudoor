'use strict';
const express = require('express');
const db = require('../db');
const { absPath } = require('../lib/files');
const { isHrUp, teamFilter } = require('../lib/scope');
const { notFound } = require('../lib/errors');

const r = express.Router();

r.get('/:id', (req, res) => {
  if (!/^[0-9a-f-]{36}$/.test(req.params.id)) throw notFound();
  const f = db.prepare('SELECT * FROM files WHERE id = ?').get(req.params.id);
  if (!f) throw notFound();
  let allowed = f.owner_id === req.user.id || isHrUp(req.user);
  if (!allowed && req.user.role === 'manager') {
    const t = teamFilter(req.user, 'u');
    allowed = !!db.prepare(`SELECT 1 FROM users u WHERE u.id = ? AND ${t.sql}`).get(f.owner_id, ...t.params);
  }
  if (!allowed) throw notFound(); // do not reveal existence
  res.set({ 'Content-Type': f.mime, 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff',
    'Content-Disposition': 'inline', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox" });
  res.sendFile(absPath(f));
});

module.exports = r;
