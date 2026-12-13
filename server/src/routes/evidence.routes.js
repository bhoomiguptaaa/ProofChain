'use strict';

const express = require('express');

const { createEvidenceController } = require('../controllers/evidence.controller');
const { singleFile } = require('../middleware/upload');
const { requireAuth } = require('../middleware/auth');
const { csrfProtection } = require('../middleware/csrf');

/**
 * Evidence routes for a shipment, mounted at /api/shipments.
 * Every handler is authenticated; the service scopes suppliers to their own
 * shipments, so anything else is a 404.
 *
 * @param {{ JWT_SECRET: string, COOKIE_SECURE: boolean, CLIENT_ORIGIN: string }} config
 * @returns {import('express').Router}
 */
function createShipmentEvidenceRouter(config) {
  const router = express.Router();
  const controller = createEvidenceController();

  router.post(
    '/:id/evidence',
    requireAuth(config),
    csrfProtection(config),
    singleFile,
    controller.upload
  );

  router.get('/:id/evidence', requireAuth(config), controller.list);

  return router;
}

/**
 * Evidence download, mounted at /api/evidence.
 *
 * @param {{ JWT_SECRET: string }} config
 * @returns {import('express').Router}
 */
function createEvidenceRouter(config) {
  const router = express.Router();
  const controller = createEvidenceController();

  router.get('/:id/download', requireAuth(config), controller.download);
  router.get('/:id/file', requireAuth(config), controller.download);

  return router;
}

module.exports = { createShipmentEvidenceRouter, createEvidenceRouter };
