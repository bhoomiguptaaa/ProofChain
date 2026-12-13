'use strict';

const express = require('express');

const { createShipmentController } = require('../controllers/shipment.controller');
const { validateBody } = require('../middleware/validate');
const {
  createShipmentSchema,
  receiveShipmentSchema,
} = require('../validators/shipment.validator');
const { requireAuth, requireRole } = require('../middleware/auth');
const { csrfProtection } = require('../middleware/csrf');

/**
 * Shipment routes, mounted at /api/shipments.
 *
 * Reads are available to every authenticated role; the service scopes suppliers
 * to their own shipments. Writes carry `requireRole` plus CSRF protection.
 *
 * @param {{ JWT_SECRET: string, COOKIE_SECURE: boolean, CLIENT_ORIGIN: string }} config
 * @returns {import('express').Router}
 */
function createShipmentRouter(config) {
  const router = express.Router();
  const controller = createShipmentController();

  router.post(
    '/',
    requireAuth(config),
    requireRole('procurement', 'admin'),
    csrfProtection(config),
    validateBody(createShipmentSchema),
    controller.create
  );

  router.get('/', requireAuth(config), controller.list);

  router.post(
    '/:id/receive',
    requireAuth(config),
    requireRole('warehouse', 'admin'),
    csrfProtection(config),
    validateBody(receiveShipmentSchema),
    controller.receive
  );

  router.get('/:id', requireAuth(config), controller.getById);
  router.get('/:id/timeline', requireAuth(config), controller.timeline);
  router.get('/:id/verify', requireAuth(config), controller.verify);
  router.get('/:id/report.pdf', requireAuth(config), controller.report);

  return router;
}

module.exports = { createShipmentRouter };
