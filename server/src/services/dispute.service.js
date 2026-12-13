'use strict';

const mongoose = require('mongoose');

const Dispute = require('../models/Dispute');
const { DISPUTE_STATUSES } = require('../models/Dispute');
const Shipment = require('../models/Shipment');
const { appendEvent, applyChainTip } = require('./auditChain.service');
const { AppError } = require('../middleware/errorHandler');

/** Only the fields a dispute view needs from its shipment. */
const SHIPMENT_POPULATE = {
  path: 'shipment',
  select: 'poNumber status supplier',
};

function disputeNotFound() {
  return new AppError('Dispute not found', 404, { code: 'DISPUTE_NOT_FOUND' });
}

function disputeClosed() {
  return new AppError('This dispute is resolved and can no longer change', 409, {
    code: 'DISPUTE_CLOSED',
  });
}

function canSee(actor, shipment) {
  if (actor.role === 'supplier') {
    return String(shipment.supplier) === String(actor.id);
  }

  return true;
}

/**
 * Loads a dispute plus its shipment. Missing, orphaned, and out-of-scope
 * disputes all return the same 404 so existence is never disclosed.
 */
async function loadVisibleDispute(actor, disputeId) {
  if (!mongoose.isValidObjectId(disputeId)) {
    throw disputeNotFound();
  }

  const dispute = await Dispute.findById(disputeId);

  if (!dispute) {
    throw disputeNotFound();
  }

  const shipment = await Shipment.findById(dispute.shipment);

  if (!shipment || !canSee(actor, shipment)) {
    throw disputeNotFound();
  }

  return { dispute, shipment };
}

/** Persists (and signs) the new chain head/sequence after an event append. */
async function recordChainTip(shipment, event) {
  applyChainTip(shipment, event);
  await shipment.save();
}

/**
 * Disputes the actor may see, newest first. Suppliers are limited to disputes
 * on their own shipments.
 *
 * @param {{ id: string, role: string }} actor
 * @param {{ status?: string }} [filters]
 * @returns {Promise<object[]>}
 */
async function listDisputes(actor, filters = {}) {
  const query = {};

  if (filters.status) {
    if (!DISPUTE_STATUSES.includes(filters.status)) {
      throw new AppError(
        `status must be one of ${DISPUTE_STATUSES.join(', ')}`,
        400,
        { code: 'INVALID_STATUS' }
      );
    }

    query.status = filters.status;
  }

  if (actor.role === 'supplier') {
    const shipments = await Shipment.find({ supplier: actor.id }).select('_id').lean();

    query.shipment = { $in: shipments.map((shipment) => shipment._id) };
  }

  return Dispute.find(query)
    .populate(SHIPMENT_POPULATE)
    .sort({ createdAt: -1 })
    .limit(200);
}

/**
 * @param {{ id: string, role: string }} actor
 * @param {string} disputeId
 * @returns {Promise<object>}
 */
async function getDisputeById(actor, disputeId) {
  const { dispute } = await loadVisibleDispute(actor, disputeId);

  return dispute.populate(SHIPMENT_POPULATE);
}

/**
 * Appends a comment and, if a supplier replies to an `open` dispute, moves it
 * to `supplier_responded`. Both the comment and the status change are recorded
 * on the shipment's hash chain.
 *
 * @param {{ id: string, role: string }} actor
 * `eventTimestamp` is programmatic only (seed data); HTTP bodies are validated
 * by Zod, which strips unknown keys before the service sees them.
 *
 * @param {string} disputeId
 * @param {{ message: string, eventTimestamp?: Date | string }} input
 * @returns {Promise<object>} the updated dispute
 */
async function addDisputeComment(
  actor,
  disputeId,
  { message, eventTimestamp }
) {
  const { dispute, shipment } = await loadVisibleDispute(actor, disputeId);

  if (dispute.status === 'resolved') {
    throw disputeClosed();
  }

  const previousStatus = dispute.status;
  // The comment and its chain event describe the same moment.
  const commentedAt = eventTimestamp ? new Date(eventTimestamp) : new Date();

  dispute.comments.push({
    author: actor.id,
    authorRole: actor.role,
    message,
    createdAt: commentedAt,
  });

  if (actor.role === 'supplier' && dispute.status === 'open') {
    dispute.status = 'supplier_responded';
  }

  await dispute.save();

  const event = await appendEvent({
    shipmentId: shipment._id,
    eventType: 'DISPUTE_COMMENT',
    actorId: actor.id,
    actorRole: actor.role,
    payload: {
      disputeId: String(dispute._id),
      message,
      previousStatus,
      status: dispute.status,
    },
    timestamp: commentedAt,
  });

  await recordChainTip(shipment, event);

  return dispute.populate(SHIPMENT_POPULATE);
}

/**
 * Procurement/admin status change. `resolved` also closes the shipment, and the
 * chain records a distinct RESOLVED event rather than a generic STATUS_CHANGED.
 *
 * @param {{ id: string, role: string }} actor
 * @param {string} disputeId
 * @param {{
 *   status: string,
 *   note?: string,
 *   resolutionOutcome?: string,
 *   resolutionAmount?: number,
 *   resolvedAmountCents?: number,
 *   eventTimestamp?: Date | string,
 * }} input
 * @returns {Promise<object>} the updated dispute
 */
async function updateDisputeStatus(
  actor,
  disputeId,
  {
    status,
    note = '',
    resolutionOutcome,
    resolutionAmount,
    resolvedAmountCents,
    eventTimestamp,
  }
) {
  const { dispute, shipment } = await loadVisibleDispute(actor, disputeId);

  if (dispute.status === 'resolved') {
    throw disputeClosed();
  }

  if (dispute.status === status) {
    throw new AppError('The dispute already has this status', 409, {
      code: 'INVALID_STATUS_TRANSITION',
    });
  }

  const previousStatus = dispute.status;

  // `resolvedAmountCents` is a deprecated alias for `resolutionAmount`; the
  // Zod schema already validated whichever one the client sent.
  const settledAmount =
    resolutionAmount !== undefined
      ? resolutionAmount
      : resolvedAmountCents !== undefined
        ? resolvedAmountCents / 100
        : undefined;

  // Closing a dispute must say how it ended and how much was settled. The HTTP
  // validator enforces this; this guard covers direct service callers such as
  // the demo seeder.
  if (status === 'resolved') {
    if (!resolutionOutcome || settledAmount === undefined) {
      throw new AppError('Request validation failed', 400, {
        code: 'VALIDATION_ERROR',
        details: {
          ...(resolutionOutcome
            ? {}
            : { resolutionOutcome: 'resolutionOutcome is required when resolving a dispute' }),
          ...(settledAmount === undefined
            ? { resolutionAmount: 'resolutionAmount is required when resolving a dispute' }
            : {}),
        },
      });
    }
  }

  dispute.status = status;

  // Resolution detail is recorded once, on the closing transition.
  if (status === 'resolved') {
    dispute.resolutionOutcome = resolutionOutcome;
    dispute.resolutionAmount = settledAmount;
    dispute.resolvedAt = eventTimestamp ? new Date(eventTimestamp) : new Date();
  }

  await dispute.save();

  const event = await appendEvent({
    shipmentId: shipment._id,
    eventType: status === 'resolved' ? 'RESOLVED' : 'STATUS_CHANGED',
    actorId: actor.id,
    actorRole: actor.role,
    payload: {
      disputeId: String(dispute._id),
      previousStatus,
      status,
      note: note || '',
      ...(status === 'resolved'
        ? {
            resolutionOutcome: dispute.resolutionOutcome,
            resolutionAmount: dispute.resolutionAmount,
          }
        : {}),
    },
    timestamp: eventTimestamp,
  });

  if (status === 'resolved') {
    shipment.status = 'resolved';
  }

  await recordChainTip(shipment, event);

  return dispute.populate(SHIPMENT_POPULATE);
}

module.exports = {
  listDisputes,
  getDisputeById,
  addDisputeComment,
  updateDisputeStatus,
};
