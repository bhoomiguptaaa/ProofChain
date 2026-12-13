'use strict';

/**
 * Error carrying an HTTP status and an optional machine-readable code.
 * Anything that is not an AppError becomes an opaque 500.
 */
class AppError extends Error {
  /**
   * @param {string} message safe, user-facing message
   * @param {number} [statusCode]
   * @param {{ code?: string, details?: unknown }} [options]
   */
  constructor(message, statusCode = 500, options = {}) {
    super(message);

    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = options.code;
    this.details = options.details;
    this.isOperational = true;

    if (typeof Error.captureStackTrace === 'function') {
      Error.captureStackTrace(this, AppError);
    }
  }
}

function isProduction(req) {
  const appEnv = req.app && typeof req.app.get === 'function' ? req.app.get('env') : undefined;
  return (appEnv || process.env.NODE_ENV) === 'production';
}

/** Ends unmatched requests through the shared error shape. */
function notFoundHandler(req, res, next) {
  next(
    new AppError(`Route not found: ${req.method} ${req.originalUrl}`, 404, {
      code: 'NOT_FOUND',
    })
  );
}

/**
 * Central error handler. Must be mounted last, with four arguments.
 * Response shape: { error: { message, code?, details? } }.
 */
// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, next) {
  if (res.headersSent) {
    return next(err);
  }

  const production = isProduction(req);
  let statusCode = 500;
  let code = 'INTERNAL_ERROR';
  let message = 'Internal server error';
  let details;

  if (err instanceof AppError) {
    statusCode = err.statusCode;
    code = err.code || code;
    message = err.message;
    details = err.details;
  } else if (err.type === 'entity.parse.failed' || (err instanceof SyntaxError && err.status === 400)) {
    statusCode = 400;
    code = 'INVALID_JSON';
    message = 'Malformed JSON in request body';
  } else if (err.type === 'entity.too.large') {
    statusCode = 413;
    code = 'PAYLOAD_TOO_LARGE';
    message = 'Request body is too large';
  } else {
    // Unexpected: log server-side, never expose the original message in production.
    if (!production) {
      console.error('[error]', err);
    }
    if (!production && err instanceof Error && err.message) {
      message = err.message;
    }
  }

  if (statusCode >= 500 && production) {
    console.error('[error]', err && err.stack ? err.stack : err);
  }

  const body = { error: { message } };
  if (code) {
    body.error.code = code;
  }
  if (details !== undefined) {
    body.error.details = details;
  }

  return res.status(statusCode).json(body);
}

module.exports = { AppError, notFoundHandler, errorHandler };
