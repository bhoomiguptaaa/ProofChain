'use strict';

const {
  createShipment,
  listShipments,
  getShipmentById,
  receiveShipment,
  recordSupplierClaim,
  getTimeline,
  verifyShipmentChain,
  getSupplierReceipt,
  tamperShipmentChain,
  restoreShipmentChain,
} = require('../services/shipment.service');
const { generateReport } = require('../services/report.service');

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

    supplierClaim: asyncHandler(async (req, res) => {
      const shipment = await recordSupplierClaim(req.user, req.params.id, req.body);

      return res.status(200).json({ shipment });
    }),

    timeline: asyncHandler(async (req, res) => {
      const events = await getTimeline(req.user, req.params.id);

      return res.status(200).json({ events });
    }),

    verify: asyncHandler(async (req, res) => {
      const result = await verifyShipmentChain(req.user, req.params.id);

      return res.status(200).json(result);
    }),

    receipt: asyncHandler(async (req, res) => {
      const { receipt, fileName } = await getSupplierReceipt(req.user, req.params.id);

      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${fileName}"`
      );
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'no-store');

      return res.status(200).send(JSON.stringify(receipt, null, 2));
    }),

    demoTamper: asyncHandler(async (req, res) => {
      const result = await tamperShipmentChain(req.user, req.params.id, {
        seq: req.body && req.body.seq !== undefined ? Number(req.body.seq) : undefined,
      });

      return res.status(200).json(result);
    }),

    demoRestore: asyncHandler(async (req, res) => {
      const result = await restoreShipmentChain(req.user, req.params.id);

      return res.status(200).json(result);
    }),

    report: asyncHandler(async (req, res) => {
      const { buffer, fileName } = await generateReport(req.user, req.params.id);

      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${fileName}"`
      );
      res.setHeader('Content-Length', buffer.length);
      res.setHeader('X-Content-Type-Options', 'nosniff');

      return res.status(200).send(buffer);
    }),
  };
}

module.exports = { createShipmentController };
