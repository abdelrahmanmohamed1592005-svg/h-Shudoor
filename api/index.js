'use strict';
// Vercel serverless entry: every /api/* request (and /vendor/*) is handled by the Express app.
module.exports = require('../server/index').createApp();
