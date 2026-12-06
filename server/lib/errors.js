'use strict';
class HttpError extends Error {
  constructor(status, code, message, details) {
    super(message || code);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}
const bad = (code, msg, details) => new HttpError(400, code, msg, details);
const forbidden = (msg = 'You are not allowed to do this') => new HttpError(403, 'forbidden', msg);
const notFound = (msg = 'Not found') => new HttpError(404, 'not_found', msg);
const conflict = (code, msg, details) => new HttpError(409, code, msg, details);
module.exports = { HttpError, bad, forbidden, notFound, conflict };
