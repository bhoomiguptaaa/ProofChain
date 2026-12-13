'use strict';

const { AppError } = require('./errorHandler');

/**
 * Flattens Zod issues into { "field.path": "message" }. The first message per
 * field wins, so the response stays small and predictable.
 *
 * @param {import('zod').core.$ZodIssue[]} issues
 * @returns {Record<string, string>}
 */
function formatIssues(issues) {
  const details = {};

  for (const issue of issues) {
    const key = issue.path.length > 0 ? issue.path.join('.') : '_';
    if (!(key in details)) {
      details[key] = issue.message;
    }
  }

  return details;
}

/**
 * Validates req.body against a Zod schema.
 * On success, req.body is replaced with the parsed value, so unknown keys
 * (for example a client-supplied `role`) are stripped before controllers run.
 * On failure, forwards a 400 AppError with a per-field details map.
 *
 * @param {{ safeParse: (value: unknown) => any }} schema
 * @returns {(req: import('express').Request, res: import('express').Response, next: import('express').NextFunction) => void}
 */
function validateBody(schema) {
  if (!schema || typeof schema.safeParse !== 'function') {
    throw new TypeError('validateBody requires a Zod schema with safeParse()');
  }

  return function validate(req, res, next) {
    const result = schema.safeParse(req.body === undefined ? {} : req.body);

    if (!result.success) {
      return next(
        new AppError('Request validation failed', 400, {
          code: 'VALIDATION_ERROR',
          details: formatIssues(result.error.issues),
        })
      );
    }

    req.body = result.data;
    return next();
  };
}

module.exports = { validateBody };
