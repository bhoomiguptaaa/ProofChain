'use strict';

const express = require('express');

const { createShipmentController } = require('../controllers/shipment.controller');
const { validateBody } = require('../middleware/validate');
const {
  createShipmentSchema,
  receiveShipmentSchema,
  supplierClaimSchema,
} = require('../validators/shipment.validator');
const { requireAuth, requireRole } = require('../middleware/auth');
const { csrfProtection } = require('../middleware/csrf');
const { AppError } = require('../middleware/errorHandler');

/**
 * Demo-only endpoints (#3) are disabled unless ENABLE_TAMPER_DEMO is exactly
 * "true" — in every environment, including test and development, so a
 * misconfigured deployment cannot be tampered with by default. They also
 * require an authenticated admin (see the routes) and a CSRF token.
 */
function tamperDemoGuard() {
  return function guard(req, res, next) {
    const enabled = process.env.ENABLE_TAMPER_DEMO === 'true';

    if (!enabled) {
      return next(
        new AppError('Tamper demo endpoints are disabled', 403, {
          code: 'DEMO_DISABLED',
        })
      );
    }

    return next();
  };
}

/** Rejects a demo body whose `seq` is not a positive integer. */
function validateTamperBody(req, res, next) {
  const { seq } = req.body || {};

  if (seq !== undefined && (!Number.isInteger(seq) || seq < 1)) {
    return next(
      new AppError('seq must be a positive integer', 400, {
        code: 'VALIDATION_ERROR',
        details: { seq: 'seq must be a positive integer' },
      })
    );
  }

  return next();
}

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

  // The supplier's own shipped-quantity declaration. Suppliers are scoped to
  // their own shipments by the service; admins may record it on any shipment.
  router.patch(
    '/:id/supplier-claim',
    requireAuth(config),
    requireRole('supplier', 'admin'),
    csrfProtection(config),
    validateBody(supplierClaimSchema),
    controller.supplierClaim
  );

  // Demo-only: break / repair one event without recomputing its hash. The
  // admin role check, the ENABLE_TAMPER_DEMO flag and the CSRF token all run,
  // so this cannot be reached by procurement, warehouse, suppliers or an
  // anonymous visitor. `/demo-tamper` and `/demo-restore` are kept as aliases
  // for the existing client.
  const demoGuard = tamperDemoGuard();

  for (const tamperPath of ['/:id/tamper', '/:id/demo-tamper']) {
    router.post(
      tamperPath,
      requireAuth(config),
      requireRole('admin'),
      csrfProtection(config),
      demoGuard,
      validateTamperBody,
      controller.demoTamper
    );
  }

  for (const restorePath of ['/:id/restore', '/:id/demo-restore']) {
    router.post(
      restorePath,
      requireAuth(config),
      requireRole('admin'),
      csrfProtection(config),
      demoGuard,
      controller.demoRestore
    );
  }

  router.get('/:id', requireAuth(config), controller.getById);
  router.get('/:id/timeline', requireAuth(config), controller.timeline);
  router.get('/:id/verify', requireAuth(config), controller.verify);
  router.get('/:id/receipt', requireAuth(config), controller.receipt);
  router.get('/:id/report.pdf', requireAuth(config), controller.report);

  return router;
}

module.exports = { createShipmentRouter };
