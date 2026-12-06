'use strict';
const path = require('path');
const fs = require('fs');
const express = require('express');
const helmet = require('helmet');
const compression = require('compression');
const cookieParser = require('cookie-parser');
const { rateLimit } = require('express-rate-limit');
const config = require('./config');
const db = require('./db');
const { loadUser, requireAuth, requireRole, requirePanel, requireStaff } = require('./middleware/auth');
const csrf = require('./middleware/csrf');
const errorHandler = require('./middleware/errors');
const { HttpError } = require('./lib/errors');
const bootstrap = require('./db/bootstrap');
const settings = require('./lib/settings');
const jobs = require('./lib/jobs');
const { PgStore } = require('./lib/ratestore');

/** First request on a fresh instance: create tables if missing, then first-run data. */
let readyP = null;
function ensureReady() {
  if (!readyP) {
    readyP = (async () => {
      if (!(await db.schemaIsCurrent())) await db.migrate();
      await bootstrap();
    })().catch((e) => { readyP = null; throw e; });
  }
  return readyP;
}

/** A setup problem (database settings on Vercel) explained in plain words, without revealing any secret. */
function setupError(e) {
  const m = String(e?.message || '');
  let msg;
  if (!config.databaseUrl) msg = 'DATABASE_URL مش متحط في إعدادات Vercel (Environment Variables).';
  else if (e?.code === 'ENOTFOUND' || e?.code === 'EAI_AGAIN') msg = 'عنوان قاعدة البيانات في DATABASE_URL غلط. انسخ رابط Transaction pooler من Supabase تاني.';
  else if (e?.code === '28P01' || /password authentication failed/i.test(m)) msg = 'كلمة سر قاعدة البيانات اللي في DATABASE_URL غلط. حط كلمة السر مكان [YOUR-PASSWORD] من غير الأقواس.';
  else if (/Tenant or user not found/i.test(m)) msg = 'اسم المستخدم في DATABASE_URL غلط: لازم يكون postgres.xxxx زي ما هو في رابط Transaction pooler.';
  else if (['ECONNREFUSED', 'ETIMEDOUT', 'ECONNRESET'].includes(e?.code) || /timeout|terminated/i.test(m)) msg = 'مش قادر يوصل لقاعدة البيانات. اتأكد إن الرابط هو Transaction pooler (بورت 6543) وإن مشروع Supabase شغّال (مش Paused).';
  else if (/certificate|SSL|TLS/i.test(m)) msg = 'مشكلة في شهادة الاتصال بقاعدة البيانات. امسح DATABASE_CA من Vercel أو حط الشهادة كاملة.';
  else if (/invalid URL|Invalid URL|connection string/i.test(m)) msg = 'شكل DATABASE_URL غلط. لازم يبدأ بـ postgresql:// . لو كلمة السر فيها رموز زي @ أو # غيّرها لحروف وأرقام بس.';
  else msg = 'قاعدة البيانات مش جاهزة' + (e?.code ? ` (${e.code})` : '') + '. افتح Logs في Vercel وابعت الخطأ.';
  return new HttpError(503, 'setup_error', msg);
}

function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);

  app.use(helmet({
    contentSecurityPolicy: {
      useDefaults: true,
      directives: {
        'default-src': ["'self'"],
        'script-src': ["'self'"],
        'style-src': ["'self'", "'unsafe-inline'"],
        'img-src': ["'self'", 'data:', 'blob:', 'https://server.arcgisonline.com', 'https://tile.openstreetmap.org'],
        'media-src': ["'self'", 'blob:'],
        'connect-src': ["'self'"],
        'font-src': ["'self'", 'data:'],
        'frame-ancestors': ["'none'"],
        'form-action': ["'self'"],
        'upgrade-insecure-requests': config.isProd ? [] : null,
      },
    },
    crossOriginEmbedderPolicy: false,
    // Send only our site name to other sites (never the page path): the map tiles require it.
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    strictTransportSecurity: config.isProd ? { maxAge: 31536000, includeSubDomains: true } : false,
  }));
  app.use((_req, res, next) => { res.set('Permissions-Policy', 'camera=(self), geolocation=(self), microphone=()'); next(); });
  app.use(compression());
  app.use(cookieParser());
  app.use(express.json({ limit: '4mb' }));

  // ---------- API ----------
  const api = express.Router();
  api.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  api.use(async (_req, _res, next) => {
    try { await ensureReady(); await settings.reload(); }
    catch (e) { console.error('Database not ready:', e.code || '', e.message); throw setupError(e); }
    next();
  });
  // Scheduled jobs: Vercel Cron calls this with CRON_SECRET. (Locally they also run on a timer.)
  api.get('/cron/jobs', async (req, res) => {
    const { safeEqual } = require('./lib/security');
    if (!config.cronSecret || !safeEqual(req.get('authorization') || '', 'Bearer ' + config.cronSecret)) throw new HttpError(401, 'unauthorized', 'Bad cron secret');
    res.json({ ok: true, result: await jobs.runAll() });
  });
  // Serverless safety net: if no cron ran for 10 minutes, the next request runs the jobs once.
  // The user's request does not wait: Vercel keeps the function alive until the jobs finish (waitUntil).
  if (config.isVercel) {
    const { waitUntil } = require('@vercel/functions');
    api.use((_req, _res, next) => { waitUntil(jobs.runIfDue(10).catch((e) => console.error('jobs', e.message))); next(); });
  }
  api.use(rateLimit({ windowMs: 60e3, limit: config.isTest ? 10000 : 300, standardHeaders: 'draft-7', legacyHeaders: false, store: new PgStore('api') }));
  api.use(loadUser);
  api.use(csrf);
  api.get('/health', (_req, res) => res.json({ ok: true }));
  api.use('/auth', require('./routes/auth'));
  api.use('/me', requireAuth, requireStaff, require('./routes/me'));
  api.use('/attendance', requireAuth, requireStaff, require('./routes/attendance'));
  api.use('/requests', requireAuth, requireStaff, require('./routes/requests'));
  api.use('/files', requireAuth, require('./routes/files'));
  api.use('/admin', requireAuth, requirePanel, require('./routes/admin'));
  api.use('/dev', requireAuth, requireRole('developer'), require('./routes/dev'));
  api.use((_req, _res, next) => next(new HttpError(404, 'not_found', 'Unknown endpoint')));
  app.use('/api', api);

  // ---------- Static front-ends ----------
  const pub = path.join(__dirname, '..', 'public');
  const nm = path.join(__dirname, '..', 'node_modules');
  const statics = { maxAge: config.isProd ? '1h' : 0, index: 'index.html' };
  app.use('/vendor/leaflet', express.static(path.join(nm, 'leaflet', 'dist'), statics));
  app.use('/vendor/fonts/poppins', express.static(path.join(nm, '@fontsource', 'poppins'), statics));
  app.use('/vendor/fonts/cairo', express.static(path.join(nm, '@fontsource', 'cairo'), statics));
  app.get('/', (_req, res) => res.redirect('/app/'));
  app.use(express.static(pub, statics));
  app.use((req, res, next) => {
    if (req.method !== 'GET') return next();
    const m = /^\/(app|admin|dev)\//.exec(req.path);
    const f = m && path.join(pub, m[1], 'index.html');
    if (f && fs.existsSync(f)) return res.sendFile(f);
    next();
  });
  app.use((_req, res) => res.status(404).send('Not found'));
  app.use(errorHandler);
  return app;
}

if (require.main === module) {
  const app = createApp();
  ensureReady().then(() => jobs.start()).catch((e) => { console.error('Database not ready:', e.message); process.exit(1); });
  const server = app.listen(config.port, () => console.log(`H&S(HR) running on http://localhost:${config.port}`));
  const shutdown = () => { server.close(async () => { await db.close(); process.exit(0); }); setTimeout(() => process.exit(1), 5000).unref(); };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

module.exports = { createApp, ensureReady };
