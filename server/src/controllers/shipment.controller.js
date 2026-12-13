'use strict';

const {
  createShipment,
  listShipments,
  getShipmentById,
  receiveShipment,
  getTimeline,
  verifyShipmentChain,
} = require('../services/shipment.service');

/** Forwards rejected promises to the central error handler. */
function asyncHandler(handler) {
  return function wrapped(req, res, next) {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}

/** Identity always comes from requireAuth, never from the body or query. */
function createShipmentController() {
  return {
    create: asyncHandler(async (req, res) => {
      const shipment = await createShipment(req.user, req.body);

      return res.status(201).json({ shipment });
    }),

    list: asyncHandler(async (req, res) => {
      const shipments = await listShipments(req.user, {
        status: req.query.status,
        poNumber: req.query.poNumber,
      });

      return res.status(200).json({ shipments });
    }),

    getById: asyncHandler(async (req, res) => {
      const shipment = await getShipmentById(req.user, req.params.id);

      return res.status(200).json({ shipment });
    }),

    receive: asyncHandler(async (req, res) => {
      const { shipment, dispute } = await receiveShipment(
        req.user,
        req.params.id,
        req.body
      );

      const body = { shipment };
      if (dispute) {
        body.dispute = dispute;
      }

      return res.status(201).json(body);
    }),

    timeline: asyncHandler(async (req, res) => {
      const events = await getTimeline(req.user, req.params.id);

      return res.status(200).json({ events });
    }),

    verify: asyncHandler(async (req, res) => {
      const result = await verifyShipmentChain(req.user, req.params.id);

      return res.status(200).json(result);
    }),
  };
}

module.exports = { createShipmentController };
