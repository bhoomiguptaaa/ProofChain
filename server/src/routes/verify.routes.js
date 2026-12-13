'use strict';

const express = require('express');
const { rateLimit } = require('express-rate-limit');

const { publicVerify } = require('../services/shipment.service');

const WINDOW_MS = 15 * 60 * 1000;

/** Public verifier: no session, its own tighter budget, no CSRF (read-only). */
function verifyRateLimit(nodeEnv) {
  return rateLimit({
    windowMs: WINDOW_MS,
    limit: nodeEnv === 'test' ? 1000 : 60,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      error: {
        message: 'Too many verification attempts, please try again later',
        code: 'RATE_LIMITED',
      },
    },
  });
}

/**
 * Mounted at /api/verify. The token is the only credential.
 *
 * @param {{ NODE_ENV: string }} config
 * @returns {import('express').Router}
 */
function createVerifyRouter(config) {
  const router = express.Router();
  const limiter = verifyRateLimit(config && config.NODE_ENV);

  router.get(
    '/:token',
    limiter,
    (req, res, next) => {
      Promise.resolve(publicVerify(req.params.token))
        .then((result) => res.status(200).json(result))
        .catch(next);
    }
  );

  return router;
}

module.exports = { createVerifyRouter };
