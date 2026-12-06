'use strict';
const config = require('../config');
const { HttpError } = require('../lib/errors');

/**
 * Defence in depth for state-changing requests on top of SameSite=Strict cookies:
 *  1. a custom header that cross-site forms cannot send without a CORS preflight;
 *  2. Origin / Referer must match the host (or a configured APP_ORIGIN).
 */
module.exports = function csrf(req, _res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (req.get('x-requested-with') !== 'hudoor') return next(new HttpError(403, 'csrf', 'Missing request header'));
  let origin = req.get('origin');
  if (!origin && req.get('referer')) { try { origin = new URL(req.get('referer')).origin; } catch { return next(new HttpError(403, 'csrf', 'Bad referer')); } }
  if (origin) {
    const self = `${req.protocol}://${req.get('host')}`;
    if (origin !== self && !config.appOrigins.includes(origin)) {
      return next(new HttpError(403, 'csrf', 'Cross-origin request blocked'));
    }
  }
  next();
};
