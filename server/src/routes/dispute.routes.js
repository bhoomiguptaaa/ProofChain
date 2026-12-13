'use strict';

const express = require('express');

const { createDisputeController } = require('../controllers/dispute.controller');
const { validateBody } = require('../middleware/validate');
const {
  addCommentSchema,
  updateDisputeStatusSchema,
} = require('../validators/dispute.validator');
const { requireAuth, requireRole } = require('../middleware/auth');
const { csrfProtection } = require('../middleware/csrf');

/**
 * Dispute routes, mounted at /api/disputes.
 *
 * Reads are available to every authenticated role and scoped to the actor's
 * shipments. Comments are open to all participants; status changes belong to
 * procurement and admin.
 *
 * @param {{ JWT_SECRET: string, COOKIE_SECURE: boolean, CLIENT_ORIGIN: string }} config
 * @returns {import('express').Router}
 */
function createDisputeRouter(config) {
  const router = express.Router();
  const controller = createDisputeController();

  router.get('/', requireAuth(config), controller.list);
  router.get('/:id', requireAuth(config), controller.getById);

  router.post(
    '/:id/comments',
    requireAuth(config),
    csrfProtection(config),
    validateBody(addCommentSchema),
    controller.addComment
  );

  router.patch(
    '/:id/status',
    requireAuth(config),
    requireRole('procurement', 'admin'),
    csrfProtection(config),
    validateBody(updateDisputeStatusSchema),
    controller.updateStatus
  );

  return router;
}

module.exports = { createDisputeRouter };
