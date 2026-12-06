'use strict';
const path = require('path');

const env = process.env;
const isProd = env.NODE_ENV === 'production';
const dataDir = path.resolve(env.DATA_DIR || path.join(__dirname, '..', 'data'));

module.exports = Object.freeze({
  isProd,
  isTest: env.NODE_ENV === 'test',
  port: Number(env.PORT) || 3000,
  dataDir,
  dbFile: env.DB_FILE || path.join(dataDir, 'hudoor.db'),
  uploadDir: path.join(dataDir, 'uploads'),
  backupDir: path.join(dataDir, 'backups'),
  appOrigins: (env.APP_ORIGIN || '').split(',').map(s => s.trim()).filter(Boolean),
  trustProxy: env.TRUST_PROXY ? Number(env.TRUST_PROXY) || env.TRUST_PROXY : false,
  sessionCookie: isProd ? '__Host-hudoor_sid' : 'hudoor_sid',
  sessionTtlHours: Number(env.SESSION_TTL_HOURS) || 24 * 14,
  bootstrapDevEmail: env.BOOTSTRAP_DEV_EMAIL || 'dev@hudoor.local',
  bootstrapDevPassword: env.BOOTSTRAP_DEV_PASSWORD || '',
  maxSelfieBytes: 1.5 * 1024 * 1024,
  minSelfieBytes: 4 * 1024,
});
