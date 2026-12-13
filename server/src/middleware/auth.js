'use strict';

const jwt = require('jsonwebtoken');

const { AppError } = require('./errorHandler');

/** Session cookie name. Not specified in the docs, chosen here and exported. */
const AUTH_COOKIE_NAME = 'proofchain_session';

const TOKEN_TTL = '2h';
const TOKEN_TTL_MS = 2 * 60 * 60 * 1000;
const VERIFY_ALGORITHM = 'HS256';

function unauthorized() {
  return new AppError('Authentication required', 401, { code: 'UNAUTHORIZED' });
}

/**
 * Signs the session token. The payload carries only the user id and role;
 * everything else is looked up server-side.
 *
 * @param {{ _id: unknown, role: string }} user
 * @param {{ JWT_SECRET: string }} config
 * @returns {string}
 */
function signAuthToken(user, config) {
  return jwt.sign(
    { sub: String(user._id), role: user.role },
    config.JWT_SECRET,
    { expiresIn: TOKEN_TTL, algorithm: VERIFY_ALGORITHM }
  );
}

/**
 * Sets the httpOnly session cookie.
 *
 * @param {import('express').Response} res
 * @param {string} token
 * @param {{ COOKIE_SECURE: boolean }} config
 */
function setAuthCookie(res, token, config) {
  res.cookie(AUTH_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: Boolean(config.COOKIE_SECURE),
    maxAge: TOKEN_TTL_MS,
    path: '/',
  });
}

/**
 * Clears the session cookie with the same options used to set it.
 *
 * @param {import('express').Response} res
 * @param {{ COOKIE_SECURE: boolean }} config
 */
function clearAuthCookie(res, config) {
  res.clearCookie(AUTH_COOKIE_NAME, {
    httpOnly: true,
    sameSite: 'lax',
    secure: Boolean(config.COOKIE_SECURE),
    path: '/',
  });
}

/**
 * Reads and verifies the session cookie. Any failure (absent, malformed,
 * expired, wrong signature) produces the same 401, so callers cannot learn why.
 *
 * @param {{ JWT_SECRET: string }} config
 */
function requireAuth(config) {
  return function authenticate(req, res, next) {
    const token = req.cookies ? req.cookies[AUTH_COOKIE_NAME] : undefined;

    if (!token) {
      return next(unauthorized());
    }

    let payload;

    try {
      payload = jwt.verify(token, config.JWT_SECRET, {
        algorithms: [VERIFY_ALGORITHM],
      });
    } catch {
      return next(unauthorized());
    }

    if (!payload || typeof payload !== 'object' || !payload.sub) {
      return next(unauthorized());
    }

    req.user = { id: String(payload.sub), role: payload.role };
    return next();
  };
}

/**
 * Restricts a route to the given roles. Assumes requireAuth ran first; still
 * rejects with 401 when req.user is absent so a misordered route fails closed.
 *
 * @param {...string} allowedRoles
 */
function requireRole(...allowedRoles) {
  const allowed = allowedRoles.flat();

  return function authorize(req, res, next) {
    if (!req.user) {
      return next(unauthorized());
    }

    if (!allowed.includes(req.user.role)) {
      return next(new AppError('Forbidden', 403, { code: 'FORBIDDEN' }));
    }

    return next();
  };
}

module.exports = {
  AUTH_COOKIE_NAME,
  signAuthToken,
  setAuthCookie,
  clearAuthCookie,
  requireAuth,
  requireRole,
};
