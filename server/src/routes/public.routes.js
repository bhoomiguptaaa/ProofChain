'use strict';

const express = require('express');

const { getSampleProof } = require('../services/shipment.service');

/**
 * Unauthenticated helpers for the landing page, mounted at /api/public.
 *
 * Every route here is read-only, needs no session and therefore no CSRF token;
 * it returns only data that is already public through the verifier.
 *
 * @returns {import('express').Router}
 */
function createPublicRouter() {
  const router = express.Router();

  router.get('/sample-proof', (req, res, next) => {
    Promise.resolve(getSampleProof())
      .then((proof) => res.status(200).json(proof))
      .catch(next);
  });

  return router;
}

module.exports = { createPublicRouter };
