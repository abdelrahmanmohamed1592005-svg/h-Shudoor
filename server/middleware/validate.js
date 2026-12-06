'use strict';
const { bad } = require('../lib/errors');
/** Validate req[part] against a zod schema; replaces it with the parsed (stripped) value. */
const validate = (schema, part = 'body') => (req, _res, next) => {
  const r = schema.safeParse(req[part] ?? {});
  if (!r.success) {
    const issues = r.error.issues.map(i => ({ path: i.path.join('.'), message: i.message }));
    return next(bad('validation', issues[0] ? `${issues[0].path || 'input'}: ${issues[0].message}` : 'Invalid input', issues));
  }
  if (part === 'query') req.q = r.data; else req[part] = r.data;
  next();
};
module.exports = { validate };
