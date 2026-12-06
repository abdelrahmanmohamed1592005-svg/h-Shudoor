'use strict';
// express-rate-limit store kept in Postgres, so limits hold across all serverless instances.
const db = require('../db');

class PgStore {
  constructor(prefix) { this.prefix = prefix + ':'; this.localKeys = false; }
  init(options) { this.windowMs = options.windowMs; }
  async increment(key) {
    const r = await db.get(`INSERT INTO rate_limits(key, hits, reset_at) VALUES (?, 1, now() + make_interval(secs => ?))
      ON CONFLICT (key) DO UPDATE SET
        hits = CASE WHEN rate_limits.reset_at < now() THEN 1 ELSE rate_limits.hits + 1 END,
        reset_at = CASE WHEN rate_limits.reset_at < now() THEN excluded.reset_at ELSE rate_limits.reset_at END
      RETURNING hits, reset_at`, this.prefix + key, this.windowMs / 1000);
    return { totalHits: r.hits, resetTime: new Date(r.reset_at) };
  }
  async decrement(key) { await db.run('UPDATE rate_limits SET hits = GREATEST(0, hits - 1) WHERE key = ?', this.prefix + key); }
  async resetKey(key) { await db.run('DELETE FROM rate_limits WHERE key = ?', this.prefix + key); }
}
module.exports = { PgStore };
