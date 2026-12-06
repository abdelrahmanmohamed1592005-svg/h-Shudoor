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
async function saveDataUrl(ownerId, kind, dataUrl, { allowed, maxBytes, minBytes = 0 }) {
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
  if (kind === 'selfie' && await db.get("SELECT 1 FROM files WHERE sha256 = ? AND kind = 'selfie'", sha)) {
    throw bad('duplicate_selfie', 'This photo was already used. Take a new selfie.');
  }
  const id = uuid();
  const now = new Date();
  const rel = path.posix.join(kind, String(now.getUTCFullYear()), String(now.getUTCMonth() + 1).padStart(2, '0'), `${id}.${EXT[mime]}`);
  // Record first (the unique index rejects a reused selfie), then upload; undo the record if the upload fails.
  await db.run('INSERT INTO files(id, owner_id, kind, rel_path, mime, size, sha256) VALUES (?,?,?,?,?,?,?)', id, ownerId, kind, rel, mime, buf.length, sha);
  try { await storage.put(rel, buf, mime); }
  catch (e) { await db.run('DELETE FROM files WHERE id = ?', id).catch(() => {}); throw e; }
  return { id, sha256: sha };
}

/**
 * Storage backend: a PRIVATE Supabase Storage bucket (service-role key, server side only),
 * or the local DATA_DIR/uploads folder when Supabase is not configured (dev / tests).
 * Files are never public: they are only streamed through /api/files/:id after an authorization check.
 */
const supa = () => !!(config.supabaseUrl && config.supabaseServiceKey);
const safeRel = (rel) => { if (!/^[a-z]+\/\d{4}\/\d{2}\/[0-9a-f-]{36}\.[a-z]{3,4}$/.test(rel)) throw bad('invalid_path', 'Invalid path'); return rel; };
const sHeaders = () => ({ Authorization: `Bearer ${config.supabaseServiceKey}`, apikey: config.supabaseServiceKey });
let bucketReady = false;
async function ensureBucket() {
  if (bucketReady) return;
  const r = await fetch(`${config.supabaseUrl}/storage/v1/bucket`, { method: 'POST', headers: { ...sHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: config.storageBucket, name: config.storageBucket, public: false, file_size_limit: 3 * 1024 * 1024 }) });
  if (!r.ok && r.status !== 409 && !/already exists/i.test(await r.text())) throw new Error('Could not create storage bucket: ' + r.status);
  bucketReady = true;
}
const storage = {
  async put(rel, buf, mime) {
    safeRel(rel);
    if (!supa()) {
      if (config.isVercel) throw new Error('Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY: Vercel has no permanent disk for photos.');
      const abs = path.join(config.uploadDir, rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, buf, { mode: 0o600 });
      return;
    }
    await ensureBucket();
    const r = await fetch(`${config.supabaseUrl}/storage/v1/object/${config.storageBucket}/${rel}`, {
      method: 'POST', headers: { ...sHeaders(), 'Content-Type': mime, 'x-upsert': 'false', 'cache-control': 'private, max-age=0' }, body: buf });
    if (!r.ok) throw new Error('Storage upload failed: ' + r.status);
  },
  async get(rel) {
    safeRel(rel);
    if (!supa()) return fs.readFileSync(path.join(config.uploadDir, rel));
    const r = await fetch(`${config.supabaseUrl}/storage/v1/object/${config.storageBucket}/${rel}`, { headers: sHeaders() });
    if (!r.ok) throw new Error('Storage download failed: ' + r.status);
    return Buffer.from(await r.arrayBuffer());
  },
};
module.exports = { saveDataUrl, storage };
