'use strict';

const { registerUser, loginUser, getUserById } = require('../services/auth.service');
const {
  signAuthToken,
  setAuthCookie,
  clearAuthCookie,
} = require('../middleware/auth');
const { generateCsrfToken, setCsrfCookie } = require('../middleware/csrf');

/** Forwards rejected promises to the central error handler. */
function asyncHandler(handler) {
  return function wrapped(req, res, next) {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}

/**
 * Builds the auth handlers. They are factories rather than plain functions so
 * the validated config (JWT secret, cookie flags) is injected once.
 *
 * @param {{ JWT_SECRET: string, COOKIE_SECURE: boolean, CLIENT_ORIGIN: string }} config
 */
function createAuthController(config) {
  /**
   * Starts a session: the JWT goes into an httpOnly cookie and is never put in
   * the response body. A fresh CSRF token is issued at the same time.
   */
  function startSession(res, user, statusCode) {
    const token = signAuthToken(user, config);

    setAuthCookie(res, token, config);
    setCsrfCookie(res, generateCsrfToken(), config);

    return res.status(statusCode).json({ user });
  }

  return {
    getCsrfToken: asyncHandler(async (req, res) => {
      const csrfToken = generateCsrfToken();

      setCsrfCookie(res, csrfToken, config);

      return res.status(200).json({ csrfToken });
    }),

    register: asyncHandler(async (req, res) => {
      const user = await registerUser(req.body);

      return startSession(res, user, 201);
    }),

    login: asyncHandler(async (req, res) => {
      const user = await loginUser(req.body);

      return startSession(res, user, 200);
    }),

    logout: asyncHandler(async (req, res) => {
      clearAuthCookie(res, config);

      return res.status(200).json({ message: 'Logged out successfully' });
    }),

    me: asyncHandler(async (req, res) => {
      const user = await getUserById(req.user.id);

      return res.status(200).json({ user });
    }),
  };
}

module.exports = { createAuthController };
