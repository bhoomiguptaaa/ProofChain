'use strict';

const {
  listDisputes,
  getDisputeById,
  addDisputeComment,
  updateDisputeStatus,
} = require('../services/dispute.service');

/** Forwards rejected promises to the central error handler. */
function asyncHandler(handler) {
  return function wrapped(req, res, next) {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}

/** Identity and role always come from requireAuth. */
function createDisputeController() {
  return {
    list: asyncHandler(async (req, res) => {
      const disputes = await listDisputes(req.user, { status: req.query.status });

      return res.status(200).json({ disputes });
    }),

    getById: asyncHandler(async (req, res) => {
      const dispute = await getDisputeById(req.user, req.params.id);

      return res.status(200).json({ dispute });
    }),

    addComment: asyncHandler(async (req, res) => {
      const dispute = await addDisputeComment(req.user, req.params.id, req.body);

      return res.status(201).json({ dispute });
    }),

    updateStatus: asyncHandler(async (req, res) => {
      const dispute = await updateDisputeStatus(req.user, req.params.id, req.body);

      return res.status(200).json({ dispute });
    }),
  };
}

module.exports = { createDisputeController };
