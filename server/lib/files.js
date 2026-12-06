'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const db = require('../db');
const config = require('../config');
const { bad } = require('./errors');
const { uuid } = require('./security');

const SIGS = {
  'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/png': (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  'image/webp': (b) => b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP',
  'application/pdf': (b) => b.subarray(0, 5).toString() === '%PDF-',
};
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' };

/** Decode a data: URL, verify its real type by magic bytes, and store it outside the web root. */
function saveDataUrl(ownerId, kind, dataUrl, { allowed, maxBytes, minBytes = 0 }) {
  const m = /^data:([a-z]+\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!m) throw bad('invalid_file', 'Invalid file data');
  const mime = m[1];
  if (!allowed.includes(mime)) throw bad('invalid_file_type', 'File type not allowed');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > maxBytes) throw bad('file_too_large', 'File is too large');
  if (buf.length < minBytes) throw bad('file_too_small', 'Image is too small or empty');
  if (!SIGS[mime](buf)) throw bad('invalid_file_type', 'File content does not match its type');

  const sha = crypto.createHash('sha256').update(buf).digest('hex');
  // A selfie must be a fresh capture: reusing an earlier photo (byte-identical) is rejected.
  if (kind === 'selfie' && db.prepare("SELECT 1 FROM files WHERE sha256 = ? AND kind = 'selfie'").get(sha)) {
    throw bad('duplicate_selfie', 'This photo was already used. Take a new selfie.');
  }
  const id = uuid();
  const now = new Date();
  const rel = path.join(kind, String(now.getUTCFullYear()), String(now.getUTCMonth() + 1).padStart(2, '0'), `${id}.${EXT[mime]}`);
  const abs = path.join(config.uploadDir, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, buf, { mode: 0o600 });
  db.prepare('INSERT INTO files(id, owner_id, kind, rel_path, mime, size, sha256) VALUES (?,?,?,?,?,?,?)')
    .run(id, ownerId, kind, rel, mime, buf.length, sha);
  return { id, sha256: sha };
}

function absPath(file) {
  const abs = path.resolve(config.uploadDir, file.rel_path);
  if (!abs.startsWith(path.resolve(config.uploadDir) + path.sep)) throw bad('invalid_path', 'Invalid path');
  return abs;
}
module.exports = { saveDataUrl, absPath };
