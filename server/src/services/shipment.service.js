'use strict';

const crypto = require('crypto');

const mongoose = require('mongoose');

const Shipment = require('../models/Shipment');
const { SHIPMENT_STATUSES } = require('../models/Shipment');
const Dispute = require('../models/Dispute');
const AuditEvent = require('../models/AuditEvent');
const User = require('../models/User');
const {
  appendEvent,
  applyChainTip,
  verifyChain,
  verifyShipmentHeadSignature,
  SIGNATURE_ALGORITHM,
} = require('./auditChain.service');
const { AppError } = require('../middleware/errorHandler');

const DUPLICATE_KEY_ERROR = 11000;

function shipmentNotFound() {
  return new AppError('Shipment not found', 404, { code: 'SHIPMENT_NOT_FOUND' });
}

/** Any 400-level input problem the central handler should pass through. */
function invalid(message, code, details) {
  return new AppError(message, 400, { code, details });
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** A supplier may only ever see its own shipments. Everyone else sees all. */
function isVisibleTo(actor, shipment) {
  if (!actor || !shipment) {
    return false;
  }

  if (actor.role === 'supplier') {
    return String(shipment.supplier) === String(actor.id);
  }

  return true;
}

/**
 * Loads a shipment the actor is allowed to see. An out-of-scope shipment and a
 * nonexistent one both produce the same 404, so existence is not disclosed.
 */
async function loadVisibleShipment(actor, shipmentId) {
  if (!mongoose.isValidObjectId(shipmentId)) {
    throw shipmentNotFound();
  }

  const shipment = await Shipment.findById(shipmentId);

  if (!shipment || !isVisibleTo(actor, shipment)) {
    throw shipmentNotFound();
  }

  return shipment;
}

function plainItems(items) {
  return items.map((item) => ({
    sku: item.sku,
    name: item.name,
    unitPriceCents: item.unitPriceCents,
    orderedQty: item.orderedQty,
    receivedQty: item.receivedQty,
    damagedQty: item.damagedQty,
    missingQty: item.missingQty,
  }));
}

/**
 * Creates a purchase order and opens its hash chain with `PO_CREATED`.
 *
 * @param {{ id: string, role: string }} actor
 * @param {{ poNumber: string, supplierId: string, items: object[] }} data
 * @returns {Promise<object>} the created Shipment
 */
async function createShipment(actor, { poNumber, supplierId, items }) {
  let supplier = null;

  try {
    supplier = await User.findById(supplierId);
  } catch (err) {
    if (!err || err.name !== 'CastError') {
      throw err;
    }
  }

  if (!supplier || supplier.role !== 'supplier') {
    throw invalid(
      'supplierId must reference an existing user with the supplier role',
      'SUPPLIER_INVALID'
    );
  }

  const normalisedItems = items.map((item) => ({
    sku: item.sku,
    name: item.name,
    unitPriceCents: item.unitPriceCents,
    orderedQty: item.orderedQty,
    receivedQty: 0,
    damagedQty: 0,
    missingQty: 0,
  }));

  let shipment;

  try {
    shipment = await Shipment.create({
      poNumber,
      supplier: supplier._id,
      createdBy: actor.id,
      items: normalisedItems,
      status: 'po_created',
      publicVerifyToken: crypto.randomBytes(16).toString('hex'),
    });
  } catch (err) {
    if (err && err.code === DUPLICATE_KEY_ERROR) {
      throw new AppError('A shipment with this PO number already exists', 409, {
        code: 'PO_NUMBER_EXISTS',
      });
    }

    throw err;
  }

  const event = await appendEvent({
    shipmentId: shipment._id,
    eventType: 'PO_CREATED',
    actorId: actor.id,
    actorRole: actor.role,
    payload: {
      poNumber: shipment.poNumber,
      supplierId: String(supplier._id),
      createdBy: String(actor.id),
      items: plainItems(shipment.items),
    },
  });

  applyChainTip(shipment, event);
  await shipment.save();

  return shipment;
}

/**
 * Role-scoped listing: suppliers only ever see their own POs.
 *
 * @param {{ id: string, role: string }} actor
 * @param {{ status?: string, poNumber?: string }} [filters]
 * @returns {Promise<object[]>}
 */
async function listShipments(actor, filters = {}) {
  const query = {};

  if (actor.role === 'supplier') {
    query.supplier = actor.id;
  }

  if (filters.status) {
    if (!SHIPMENT_STATUSES.includes(filters.status)) {
      throw invalid(
        `status must be one of ${SHIPMENT_STATUSES.join(', ')}`,
        'INVALID_STATUS'
      );
    }

    query.status = filters.status;
  }

  if (filters.poNumber) {
    query.poNumber = new RegExp(escapeRegex(filters.poNumber.trim()), 'i');
  }

  return Shipment.find(query).sort({ createdAt: -1 }).limit(200);
}

/**
 * @param {{ id: string, role: string }} actor
 * @param {string} shipmentId
 * @returns {Promise<object>}
 */
async function getShipmentById(actor, shipmentId) {
  return loadVisibleShipment(actor, shipmentId);
}

/**
 * Reconciles a warehouse receipt against the PO and auto-opens a dispute when
 * anything is short or damaged.
 *
 * @param {{ id: string, role: string }} actor
 * @param {string} shipmentId
 * @param {{ items: object[], note?: string }} data
 * @returns {Promise<{ shipment: object, dispute: object | null }>}
 */
async function receiveShipment(actor, shipmentId, { items, note }) {
  const shipment = await loadVisibleShipment(actor, shipmentId);

  if (shipment.receivedAt || shipment.status !== 'po_created') {
    throw new AppError('This shipment has already been received', 409, {
      code: 'SHIPMENT_ALREADY_RECEIVED',
    });
  }

  const bySku = new Map();

  for (const line of items) {
    if (bySku.has(line.sku)) {
      throw invalid(`Duplicate item in receipt: ${line.sku}`, 'DUPLICATE_ITEM');
    }

    bySku.set(line.sku, line);
  }

  const knownSkus = new Set(shipment.items.map((item) => item.sku));

  for (const sku of bySku.keys()) {
    if (!knownSkus.has(sku)) {
      throw invalid(`Unknown item in receipt: ${sku}`, 'UNKNOWN_ITEM');
    }
  }

  let totalOrdered = 0;
  let totalReceived = 0;
  let totalMissing = 0;
  let totalDamaged = 0;
  let financialExposureCents = 0;

  for (const item of shipment.items) {
    const reported = bySku.get(item.sku);
    const receivedQty = reported ? reported.receivedQty : 0;
    const damagedQty = reported ? reported.damagedQty : 0;
    const missingQty = Math.max(item.orderedQty - receivedQty, 0);

    item.receivedQty = receivedQty;
    item.damagedQty = damagedQty;
    item.missingQty = missingQty;

    totalOrdered += item.orderedQty;
    totalReceived += receivedQty;
    totalMissing += missingQty;
    totalDamaged += damagedQty;
    financialExposureCents += (missingQty + damagedQty) * item.unitPriceCents;
  }

  const receiptEvent = await appendEvent({
    shipmentId: shipment._id,
    eventType: 'RECEIPT_RECORDED',
    actorId: actor.id,
    actorRole: actor.role,
    payload: {
      items: plainItems(shipment.items),
      totalOrderedQty: totalOrdered,
      totalReceivedQty: totalReceived,
      totalMissingQty: totalMissing,
      totalDamagedQty: totalDamaged,
      financialExposureCents,
      note: note || '',
    },
  });

  let dispute = null;
  let lastEvent = receiptEvent;

  if (totalMissing > 0 || totalDamaged > 0) {
    lastEvent = await appendEvent({
      shipmentId: shipment._id,
      eventType: 'DISCREPANCY_DETECTED',
      actorId: null,
      actorRole: null,
      payload: {
        totalMissingQty: totalMissing,
        totalDamagedQty: totalDamaged,
        financialExposureCents,
      },
    });

    dispute = await Dispute.create({
      shipment: shipment._id,
      // Opened by the reconciliation rule, not by a person.
      openedBy: null,
      status: 'open',
      summary: `Received ${totalReceived} of ${totalOrdered} units; ${totalMissing} missing and ${totalDamaged} damaged.`,
      shortageQty: totalMissing,
      damagedQty: totalDamaged,
      financialExposureCents,
      comments: [],
    });

    lastEvent = await appendEvent({
      shipmentId: shipment._id,
      eventType: 'DISPUTE_OPENED',
      actorId: null,
      actorRole: null,
      payload: {
        disputeId: String(dispute._id),
        summary: dispute.summary,
        shortageQty: totalMissing,
        damagedQty: totalDamaged,
        financialExposureCents,
      },
    });

    shipment.status = 'disputed';
  } else {
    shipment.status = 'received';
  }

  shipment.receivedAt = new Date();
  shipment.receivedBy = actor.id;
  shipment.financialExposureCents = financialExposureCents;
  applyChainTip(shipment, lastEvent);

  await shipment.save();

  return { shipment, dispute };
}

/**
 * Ordered audit events for a shipment the actor may see.
 *
 * @returns {Promise<object[]>}
 */
async function getTimeline(actor, shipmentId) {
  const shipment = await loadVisibleShipment(actor, shipmentId);

  return AuditEvent.find({ shipment: shipment._id }).sort({ seq: 1 }).lean();
}

/** The signed-head fields every verification response carries. */
function signatureDetails(shipment) {
  return {
    chainHeadSignature: shipment.chainHeadSignature || null,
    signatureValid: verifyShipmentHeadSignature(shipment),
  };
}

/**
 * Recomputes the chain and compares its head with the shipment's cached
 * `chainHead`, so a rewritten chain that still verifies internally is caught.
 * The head signature is reported in both outcomes: it answers a different
 * question (“did our key sign this head?”) than the chain itself.
 *
 * @returns {Promise<{
 *   valid: boolean,
 *   totalEvents: number,
 *   firstBrokenSeq: number | null,
 *   reason: string | null,
 *   headHash?: string,
 *   chainHeadSignature: string | null,
 *   signatureValid: boolean,
 * }>}
 */
async function verifyShipmentChain(actor, shipmentId) {
  const shipment = await loadVisibleShipment(actor, shipmentId);

  const result = await verifyChain(shipment._id);

  if (!result.valid) {
    return { ...result, ...signatureDetails(shipment) };
  }

  if (result.headHash !== shipment.chainHead) {
    return {
      valid: false,
      totalEvents: result.totalEvents,
      firstBrokenSeq: null,
      reason: 'CHAIN_HEAD_MISMATCH',
      ...signatureDetails(shipment),
    };
  }

  return { ...result, ...signatureDetails(shipment) };
}

/**
 * Unauthenticated proof for the holder of a shipment's `publicVerifyToken`.
 * Returns only non-sensitive summary fields: no items, prices, users, comments,
 * or evidence metadata. The chain is recomputed on every call.
 *
 * @param {string} token
 * @returns {Promise<object>}
 */
async function publicVerify(token) {
  const value = typeof token === 'string' ? token.trim() : '';

  if (value === '') {
    throw new AppError('Verification token not found', 404, {
      code: 'VERIFY_TOKEN_NOT_FOUND',
    });
  }

  const shipment = await Shipment.findOne({ publicVerifyToken: value });

  if (!shipment) {
    throw new AppError('Verification token not found', 404, {
      code: 'VERIFY_TOKEN_NOT_FOUND',
    });
  }

  const result = await verifyChain(shipment._id);

  const headMatches = result.valid && result.headHash === shipment.chainHead;

  return {
    valid: Boolean(headMatches),
    poNumber: shipment.poNumber,
    status: shipment.status,
    totalEvents: result.totalEvents,
    headHash: result.headHash || null,
    firstBrokenSeq: headMatches ? null : result.firstBrokenSeq ?? null,
    reason: headMatches ? null : result.reason || 'CHAIN_HEAD_MISMATCH',
    ...signatureDetails(shipment),
    verifiedAt: new Date().toISOString(),
  };
}

/**
 * Filename for the signed receipt. Same defensive cleaning as the PDF report so
 * a PO number can never inject header or path syntax.
 */
function receiptFileName(poNumber) {
  const safe = String(poNumber)
    .replace(/[^A-Za-z0-9._-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60);

  return `proofchain-${safe || 'shipment'}-receipt.json`;
}

/**
 * Portable, signed summary of a shipment that a supplier can hand to an
 * auditor. Contains no pricing, comments, evidence or user PII.
 *
 * @param {{ id: string, role: string }} actor
 * @param {string} shipmentId
 * @returns {Promise<{
 *   receipt: object,
 *   fileName: string,
 *   poNumber: string,
 * }>}
 */
async function getSupplierReceipt(actor, shipmentId) {
  const shipment = await loadVisibleShipment(actor, shipmentId);

  // Only identity fields: the receipt is a portable proof, not a data dump.
  await shipment.populate({ path: 'supplier', select: 'name email' });

  const chain = await verifyChain(shipment._id);
  const chainValid = Boolean(chain.valid && chain.headHash === shipment.chainHead);

  const supplier = shipment.supplier;
  const supplierId = String(supplier && supplier._id ? supplier._id : supplier);

  return {
    poNumber: shipment.poNumber,
    fileName: receiptFileName(shipment.poNumber),
    receipt: {
      poNumber: shipment.poNumber,
      shipmentId: String(shipment._id),
      supplier: supplierId,
      supplierName: (supplier && supplier.name) || null,
      supplierEmail: (supplier && supplier.email) || null,
      status: shipment.status,
      lastEventSeq: shipment.lastEventSeq,
      chainHead: shipment.chainHead || null,
      chainHeadSignature: shipment.chainHeadSignature || null,
      signatureAlgorithm: SIGNATURE_ALGORITHM,
      chainValid,
      signatureValid: verifyShipmentHeadSignature(shipment),
      generatedAt: new Date().toISOString(),
    },
  };
}

/**
 * Demo helper: corrupts one event's payload in place without touching its hash,
 * so the next verification reports HASH_MISMATCH. The original payload is
 * stashed on the event for `restoreShipmentChain`.
 *
 * @param {{ id: string, role: string }} actor
 * @param {string} shipmentId
 * @param {{ seq?: number }} [options]
 * @returns {Promise<{ seq: number, alreadyTampered: boolean, verification: object }>}
 */
async function tamperShipmentChain(actor, shipmentId, { seq } = {}) {
  const shipment = await loadVisibleShipment(actor, shipmentId);

  const query = { shipment: shipment._id };

  if (seq !== undefined) {
    query.seq = seq;
  }

  const event =
    seq === undefined
      ? await AuditEvent.findOne(query).sort({ seq: -1 })
      : await AuditEvent.findOne(query);

  if (!event) {
    throw new AppError('No audit event to tamper with', 404, {
      code: 'EVENT_NOT_FOUND',
    });
  }

  const alreadyTampered = Boolean(event.tamperedBackup);

  if (!alreadyTampered) {
    event.tamperedBackup = { payload: event.payload };
    event.payload = {
      ...(event.payload || {}),
      tampered: true,
      tamperedAt: new Date().toISOString(),
      tamperedBy: String(actor.id),
    };

    // Mixed payloads need an explicit dirty mark before save().
    event.markModified('payload');
    event.markModified('tamperedBackup');
    await event.save();
  }

  return {
    seq: event.seq,
    alreadyTampered,
    verification: await verifyShipmentChain(actor, shipmentId),
  };
}

/**
 * Demo helper: puts a previously tampered event's payload back exactly as it
 * was, which restores a valid chain.
 *
 * @param {{ id: string, role: string }} actor
 * @param {string} shipmentId
 * @returns {Promise<{ seq: number, verification: object }>}
 */
async function restoreShipmentChain(actor, shipmentId) {
  const shipment = await loadVisibleShipment(actor, shipmentId);

  const event = await AuditEvent.findOne({
    shipment: shipment._id,
    tamperedBackup: { $ne: null },
  }).sort({ seq: -1 });

  if (!event) {
    throw new AppError('This shipment has no tampered event to restore', 409, {
      code: 'NOT_TAMPERED',
    });
  }

  event.payload = event.tamperedBackup.payload;
  event.tamperedBackup = null;
  event.markModified('payload');
  event.markModified('tamperedBackup');
  await event.save();

  return {
    seq: event.seq,
    verification: await verifyShipmentChain(actor, shipmentId),
  };
}

module.exports = {
  createShipment,
  listShipments,
  getShipmentById,
  receiveShipment,
  getTimeline,
  verifyShipmentChain,
  publicVerify,
  getSupplierReceipt,
  receiptFileName,
  tamperShipmentChain,
  restoreShipmentChain,
};
