'use strict';

const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const morgan = require('morgan');
const { rateLimit } = require('express-rate-limit');

const { notFoundHandler, errorHandler } = require('./middleware/errorHandler');
const { createAuthRouter } = require('./routes/auth.routes');
const { createShipmentRouter } = require('./routes/shipment.routes');
const {
  createShipmentEvidenceRouter,
  createEvidenceRouter,
} = require('./routes/evidence.routes');
const { createVerifyRouter } = require('./routes/verify.routes');
const { createPublicRouter } = require('./routes/public.routes');
const { createDisputeRouter } = require('./routes/dispute.routes');
const { createUserRouter } = require('./routes/user.routes');
const { setSignatureSecret } = require('./services/auditChain.service');

const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const RATE_LIMIT_MAX = 300;

/**
 * Builds the Express application. Never calls listen(), so tests can pass the
 * app straight to Supertest and server.js owns the listener.
 *
 * @param {{ NODE_ENV: string, CLIENT_ORIGIN: string }} config validated config
 * @returns {import('express').Express}
 */
function createApp(config) {
  if (!config || typeof config !== 'object') {
    throw new TypeError('createApp requires a validated config object');
  }
  if (!config.CLIENT_ORIGIN) {
    throw new TypeError('createApp requires config.CLIENT_ORIGIN');
  }

  const app = express();

  // Render terminates TLS at its reverse proxy and forwards plain HTTP, so the
  // client's address only exists in X-Forwarded-For. Trusting exactly one hop
  // lets express-rate-limit key by the real client instead of the proxy, and
  // lets `secure` cookies see the original request as https.
  app.set('trust proxy', 1);

  // Every created shipment's chain head is signed with this key; config/env
  // guarantees it (HMAC_SECRET, falling back to JWT_SECRET).
  setSignatureSecret(config.HMAC_SECRET || config.JWT_SECRET);

  app.disable('x-powered-by');

  app.use(helmet());
  app.use(cors({ origin: config.CLIENT_ORIGIN, credentials: true }));
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  if (config.NODE_ENV !== 'test') {
    app.use(morgan('dev'));
  }

  app.use(
    '/api',
    rateLimit({
      windowMs: RATE_LIMIT_WINDOW_MS,
      limit: RATE_LIMIT_MAX,
      standardHeaders: true,
      legacyHeaders: false,
      message: {
        error: {
          message: 'Too many requests, please try again later',
          code: 'RATE_LIMITED',
        },
      },
    })
  );

  app.get('/api/health', (req, res) => {
    res.status(200).json({
      status: 'ok',
      service: 'proofchain-server',
      timestamp: new Date().toISOString(),
    });
  });

  app.use('/api/auth', createAuthRouter(config));
  app.use('/api/shipments', createShipmentRouter(config));
  app.use('/api/shipments', createShipmentEvidenceRouter(config));
  app.use('/api/evidence', createEvidenceRouter(config));
  app.use('/api/disputes', createDisputeRouter(config));
  app.use('/api/users', createUserRouter(config));
  app.use('/api/verify', createVerifyRouter(config));
  // Read-only and anonymous by design: no session, no CSRF token.
  app.use('/api/public', createPublicRouter());

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

module.exports = { createApp };
