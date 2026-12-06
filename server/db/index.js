'use strict';
// Postgres (Supabase) data layer.
//  - `?` placeholders are rewritten to $1..$n so SQL reads the same everywhere.
//  - db.tx(fn) runs fn in a transaction; every db.* call made inside it (in any module)
//    automatically uses the transaction's connection (AsyncLocalStorage).
const fs = require('fs');
const path = require('path');
const { AsyncLocalStorage } = require('async_hooks');
const { Pool, types } = require('pg');
const config = require('../config');

// COUNT/SUM return int8/numeric: parse to JS numbers (values here are far below 2^53).
types.setTypeParser(20, (v) => (v === null ? null : Number(v)));
types.setTypeParser(1700, (v) => (v === null ? null : Number(v)));

if (!config.databaseUrl) throw new Error('DATABASE_URL is not set (Supabase: Project settings → Database → Connection string).');

function sslOptions(url) {
  if (/localhost|127\.0\.0\.1|host=\/|@\/|sslmode=disable/.test(url)) return false;
  if (config.databaseCa) return { ca: config.databaseCa, rejectUnauthorized: true };
  console.warn('[db] DATABASE_CA is not set: TLS is used but the server certificate is not verified.');
  return { rejectUnauthorized: false };
}

const pool = new Pool({
  connectionString: config.databaseUrl.replace(/[?&]sslmode=[^&]*/, ''),
  ssl: sslOptions(config.databaseUrl),
  max: config.poolMax,
  idleTimeoutMillis: 10_000,
  connectionTimeoutMillis: 10_000,
  application_name: 'hudoor',
});
pool.on('error', (e) => console.error('[db] idle client error', e.message));

const als = new AsyncLocalStorage();

/** Convert `?` placeholders (outside quotes/comments) to $n. */
const cache = new Map();
function toPg(sql) {
  let out = cache.get(sql);
  if (out) return out;
  let n = 0; let q = null; out = '';
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i];
    if (q) { out += c; if (c === q) q = null; continue; }
    if (c === "'" || c === '"') { q = c; out += c; continue; }
    if (c === '?') { out += '$' + (++n); continue; }
    out += c;
  }
  if (cache.size < 2000) cache.set(sql, out);
  return out;
}
const norm = (params) => params.flat().map(v => (v === undefined ? null : v));

async function query(sql, params) {
  const client = als.getStore() || pool;
  return client.query(toPg(sql), norm(params));
}

const db = {
  pool,
  query,
  /** First row or undefined. */
  async get(sql, ...params) { return (await query(sql, params)).rows[0]; },
  async all(sql, ...params) { return (await query(sql, params)).rows; },
  /** Write statement; returns { changes }. */
  async run(sql, ...params) { const r = await query(sql, params); return { changes: r.rowCount, rows: r.rows }; },
  /** INSERT … returning the new row id. */
  async insert(sql, ...params) { return (await query(sql + ' RETURNING id', params)).rows[0]?.id; },
  /** Multi-statement SQL without parameters (schema). */
  async exec(sql) { const c = als.getStore() || pool; await c.query(sql); },
  /** Run fn in a transaction (nested calls reuse the outer one via savepoints). */
  async tx(fn) {
    const outer = als.getStore();
    if (outer) {
      const sp = 'sp' + Math.random().toString(36).slice(2, 10);
      await outer.query('SAVEPOINT ' + sp);
      try { const r = await fn(); await outer.query('RELEASE SAVEPOINT ' + sp); return r; }
      catch (e) { await outer.query('ROLLBACK TO SAVEPOINT ' + sp); throw e; }
    }
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const r = await als.run(client, fn);
      await client.query('COMMIT');
      return r;
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally { client.release(); }
  },
  /** Read-only transaction for the developer SQL console. */
  async readOnly(fn) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN READ ONLY; SET LOCAL statement_timeout = '5s'; SET LOCAL ROLE hudoor_sql");
      const out = await fn(client);
      // Belt and braces: if the statement managed to change its role, discard the result.
      const { rows: [who] } = await client.query('SELECT current_user AS u');
      if (who.u !== 'hudoor_sql') throw Object.assign(new Error('The query changed its role'), { code: 'role_escape' });
      return out;
    } finally { await client.query('ROLLBACK').catch(() => {}); client.release(); }
  },
  /** Create/update the schema. One instance at a time (several serverless instances may start together). */
  async migrate() {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT pg_advisory_xact_lock(hashtext('hudoor_migrate'))");
      const sql = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
      await client.query(sql);
      await client.query('INSERT INTO schema_meta(id, hash) VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET hash = excluded.hash', [db.schemaHash()]);
      await client.query('COMMIT');
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; } finally { client.release(); }
  },
  /** Fingerprint of schema.sql: when it changes (a new deploy), the schema is re-applied once. */
  schemaHash() { return require('crypto').createHash('sha256').update(fs.readFileSync(path.join(__dirname, 'schema.sql'))).digest('hex'); },
  async schemaIsCurrent() {
    const t = await db.get("SELECT to_regclass('public.schema_meta') AS t");
    if (!t.t) return false;
    return (await db.get('SELECT hash FROM schema_meta WHERE id = 1'))?.hash === db.schemaHash();
  },
  async close() { await pool.end(); },
};

module.exports = db;
