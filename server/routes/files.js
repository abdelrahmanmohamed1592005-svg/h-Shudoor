'use strict';
const express = require('express');
const db = require('../db');
const { storage } = require('../lib/files');
const { isHrUp, teamFilter } = require('../lib/scope');
const { notFound } = require('../lib/errors');

const r = express.Router();

r.get('/:id', async (req, res) => {
  if (!/^[0-9a-f-]{36}$/.test(req.params.id)) throw notFound();
  const f = await db.get('SELECT * FROM files WHERE id = ?', req.params.id);
  if (!f) throw notFound();
  let allowed = f.owner_id === req.user.id || isHrUp(req.user);
  if (!allowed && require('../lib/perms').permsOf(req.user).size) {
    const t = teamFilter(req.user, 'u');
    allowed = !!await db.get(`SELECT 1 FROM users u WHERE u.id = ? AND ${t.sql}`, f.owner_id, ...t.params);
  }
  if (!allowed) throw notFound(); // do not reveal existence
  res.set({ 'Content-Type': f.mime, 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff',
    'Content-Disposition': 'inline', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox" });
  res.send(await storage.get(f.rel_path));
});

module.exports = r;
