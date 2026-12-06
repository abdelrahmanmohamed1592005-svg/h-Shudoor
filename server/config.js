'use strict';
const path = require('path');

const env = process.env;
const isProd = env.NODE_ENV === 'production';
const isVercel = !!env.VERCEL;
const vercelOrigins = [env.VERCEL_PROJECT_PRODUCTION_URL, env.VERCEL_BRANCH_URL, env.VERCEL_URL].filter(Boolean).map(h => 'https://' + h);
const dataDir = path.resolve(env.DATA_DIR || path.join(__dirname, '..', 'data'));

module.exports = Object.freeze({
  isProd,
  isTest: env.NODE_ENV === 'test',
  port: Number(env.PORT) || 3000,
  dataDir,
  isVercel,
  databaseUrl: env.DATABASE_URL || env.POSTGRES_URL || '',
  databaseCa: env.DATABASE_CA ? env.DATABASE_CA.replace(/\\n/g, '\n') : '',
  poolMax: Number(env.PG_POOL_MAX) || (isVercel ? 3 : 10),
  // Supabase Storage for selfies / receipts. Without it files go to DATA_DIR/uploads (local dev & tests).
  supabaseUrl: (env.SUPABASE_URL || '').replace(/\/$/, ''),
  supabaseServiceKey: env.SUPABASE_SERVICE_ROLE_KEY || '',
  storageBucket: env.STORAGE_BUCKET || 'hudoor-private',
  cronSecret: env.CRON_SECRET || '',
  uploadDir: path.join(dataDir, 'uploads'),
  appOrigins: [...(env.APP_ORIGIN || '').split(',').map(s => s.trim()).filter(Boolean), ...vercelOrigins],
  trustProxy: env.TRUST_PROXY ? Number(env.TRUST_PROXY) || env.TRUST_PROXY : (isVercel ? 1 : false),
  sessionCookie: isProd ? '__Host-hudoor_sid' : 'hudoor_sid',
  sessionTtlHours: Number(env.SESSION_TTL_HOURS) || 24 * 14,
  bootstrapDevEmail: (env.BOOTSTRAP_DEV_EMAIL || 'dev@hudoor.local').toLowerCase(),
  bootstrapDevPassword: env.BOOTSTRAP_DEV_PASSWORD || '',
  maxSelfieBytes: 1.5 * 1024 * 1024,
  minSelfieBytes: 4 * 1024,
});
