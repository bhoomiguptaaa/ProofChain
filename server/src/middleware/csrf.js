'use strict';

const crypto = require('crypto');

const { AppError } = require('./errorHandler');

/** Readable companion cookie the frontend echoes back in the header. */
const CSRF_COOKIE_NAME = 'proofchain_csrf';
const CSRF_HEADER_NAME = 'x-csrf-token';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function originMismatch() {
  return new AppError('Request origin is not allowed', 403, {
    code: 'CSRF_ORIGIN_MISMATCH',
  });
}

function invalidCsrf() {
  return new AppError('Invalid CSRF token', 403, { code: 'CSRF_INVALID' });
}

/** 32 random bytes as hex: unguessable, cookie-safe, no encoding needed. */
function generateCsrfToken() {
  return crypto.randomBytes(32).toString('hex');
}

/**
 * Sets the CSRF cookie. Deliberately readable by JavaScript: the frontend must
 * be able to copy it into the request header (double-submit pattern).
 *
 * @param {import('express').Response} res
 * @param {string} token
 * @param {{ COOKIE_SECURE: boolean }} config
 */
function setCsrfCookie(res, token, config) {
  res.cookie(CSRF_COOKIE_NAME, token, {
    httpOnly: false,
    sameSite: 'lax',
    secure: Boolean(config.COOKIE_SECURE),
    path: '/',
  });
}

/** Constant-time string comparison that is safe against unequal lengths. */
function tokensMatch(a, b) {
  const left = Buffer.from(String(a), 'utf8');
  const right = Buffer.from(String(b), 'utf8');

  if (left.length !== right.length) {
    return false;
  }

  return crypto.timingSafeEqual(left, right);
}

/**
 * Validates unsafe requests against the double-submit token plus the Origin.
 * Safe methods pass straight through.
 *
 * @param {{ CLIENT_ORIGIN: string }} config
 */
function csrfProtection(config) {
  return function protect(req, res, next) {
    if (SAFE_METHODS.has(req.method)) {
      return next();
    }

    const origin = req.get('origin');

    if (origin && origin !== config.CLIENT_ORIGIN) {
      return next(originMismatch());
    }

    const cookieToken = req.cookies ? req.cookies[CSRF_COOKIE_NAME] : undefined;
    const headerToken = req.get(CSRF_HEADER_NAME);

    if (!cookieToken || !headerToken || !tokensMatch(cookieToken, headerToken)) {
      return next(invalidCsrf());
    }

    return next();
  };
}

module.exports = {
  CSRF_COOKIE_NAME,
  CSRF_HEADER_NAME,
  generateCsrfToken,
  setCsrfCookie,
  csrfProtection,
};
