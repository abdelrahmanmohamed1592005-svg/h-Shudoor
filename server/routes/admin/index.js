'use strict';
const express = require('express');
const r = express.Router();
r.use(require('./people'));
r.use(require('./org'));
r.use(require('./ops'));
module.exports = r;
