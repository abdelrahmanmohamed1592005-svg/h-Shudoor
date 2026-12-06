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
const { loadUser, requireAuth, requireRole } = require('./middleware/auth');
const csrf = require('./middleware/csrf');
const errorHandler = require('./middleware/errors');
const { HttpError } = require('./lib/errors');
const bootstrap = require('./db/bootstrap');

function createApp() {
  bootstrap();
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
        'img-src': ["'self'", 'data:', 'blob:', 'https://*.tile.openstreetmap.org'],
        'media-src': ["'self'", 'blob:'],
        'connect-src': ["'self'"],
        'font-src': ["'self'", 'data:'],
        'frame-ancestors': ["'none'"],
        'form-action': ["'self'"],
        'upgrade-insecure-requests': config.isProd ? [] : null,
      },
    },
    crossOriginEmbedderPolicy: false,
    strictTransportSecurity: config.isProd ? { maxAge: 31536000, includeSubDomains: true } : false,
  }));
  app.use((_req, res, next) => { res.set('Permissions-Policy', 'camera=(self), geolocation=(self), microphone=()'); next(); });
  app.use(compression());
  app.use(cookieParser());
  app.use(express.json({ limit: '4mb' }));

  // ---------- API ----------
  const api = express.Router();
  api.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  api.use(rateLimit({ windowMs: 60e3, limit: config.isTest ? 10000 : 300, standardHeaders: 'draft-7', legacyHeaders: false }));
  api.use(loadUser);
  api.use(csrf);
  api.get('/health', (_req, res) => res.json({ ok: true }));
  api.use('/auth', require('./routes/auth'));
  api.use('/me', requireAuth, require('./routes/me'));
  api.use('/attendance', requireAuth, require('./routes/attendance'));
  api.use('/requests', requireAuth, require('./routes/requests'));
  api.use('/files', requireAuth, require('./routes/files'));
  api.use('/admin', requireAuth, requireRole('manager'), require('./routes/admin'));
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
  require('./lib/jobs').start();
  const server = app.listen(config.port, () => console.log(`Hudoor running on http://localhost:${config.port}`));
  const shutdown = () => { server.close(() => { db.close(); process.exit(0); }); setTimeout(() => process.exit(1), 5000).unref(); };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

module.exports = { createApp };
