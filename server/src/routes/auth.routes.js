'use strict';

const express = require('express');
const { rateLimit } = require('express-rate-limit');

const { createAuthController } = require('../controllers/auth.controller');
const { validateBody } = require('../middleware/validate');
const { registerSchema, loginSchema } = require('../validators/auth.validator');
const { requireAuth } = require('../middleware/auth');
const { csrfProtection } = require('../middleware/csrf');

const WINDOW_MS = 15 * 60 * 1000;

/**
 * Credential endpoints get their own, much tighter limit than the global /api
 * one. Tests relax (not skip) it so the middleware still runs and its headers
 * remain observable.
 */
function authRateLimit(nodeEnv) {
  return rateLimit({
    windowMs: WINDOW_MS,
    limit: nodeEnv === 'test' ? 1000 : 20,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      error: {
        message: 'Too many authentication attempts, please try again later',
        code: 'RATE_LIMITED',
      },
    },
  });
}

/**
 * @param {{ JWT_SECRET: string, COOKIE_SECURE: boolean, CLIENT_ORIGIN: string, NODE_ENV: string }} config
 * @returns {import('express').Router}
 */
function createAuthRouter(config) {
  const router = express.Router();
  const controller = createAuthController(config);
  const limiter = authRateLimit(config.NODE_ENV);

  router.get('/csrf-token', controller.getCsrfToken);

  router.post('/register', limiter, validateBody(registerSchema), controller.register);
  router.post('/login', limiter, validateBody(loginSchema), controller.login);

  router.post('/logout', csrfProtection(config), controller.logout);

  router.get('/me', requireAuth(config), controller.me);

  return router;
}

module.exports = { createAuthRouter };
