'use strict';

const mongoose = require('mongoose');

const SHIPMENT_STATUSES = [
  'po_created',
  'received',
  'discrepancy_detected',
  'disputed',
  'resolved',
];

const HASH_PATTERN = /^[0-9a-f]{64}$/;
const VERIFY_TOKEN_PATTERN = /^[0-9a-f]{32,64}$/;

const integer = (min) => ({
  type: Number,
  required: true,
  min,
  validate: {
    validator: Number.isInteger,
    message: 'must be an integer',
  },
});

/**
 * One purchase-order line. Quantities are whole units and money is integer
 * minor units, so reconciliation never involves floating point.
 */
const shipmentItemSchema = new mongoose.Schema(
  {
    sku: { type: String, required: true, trim: true },
    name: { type: String, required: true, trim: true },
    unitPriceCents: integer(0),
    orderedQty: integer(1),
    /**
     * Supplier's own declaration of how many units left their dock. Null until
     * the supplier makes a structured claim; never derived from the receipt, so
     * "declared 470, received 460" stays a two-party record rather than one
     * number overwritten by the warehouse.
     */
    supplierDeclaredQty: {
      type: Number,
      default: null,
      min: 0,
      validate: {
        validator: (value) => value === null || Number.isInteger(value),
        message: 'supplierDeclaredQty must be an integer',
      },
    },
    receivedQty: { ...integer(0), required: false, default: 0 },
    damagedQty: { ...integer(0), required: false, default: 0 },
    missingQty: { ...integer(0), required: false, default: 0 },
  },
  { _id: false }
);

const shipmentSchema = new mongoose.Schema(
  {
    poNumber: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      maxlength: 64,
    },
    supplier: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    items: {
      type: [shipmentItemSchema],
      validate: {
        validator: (items) => Array.isArray(items) && items.length > 0,
        message: 'A shipment needs at least one item',
      },
    },
    status: {
      type: String,
      enum: SHIPMENT_STATUSES,
      default: 'po_created',
      index: true,
    },
    /** (missing + damaged) x unitPrice, summed over all lines. */
    financialExposureCents: {
      type: Number,
      default: 0,
      min: 0,
      validate: {
        validator: Number.isInteger,
        message: 'financialExposureCents must be an integer',
      },
    },
    receivedAt: { type: Date, default: null },
    receivedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    /** Unguessable token for the unauthenticated public verifier. */
    publicVerifyToken: {
      type: String,
      required: true,
      unique: true,
      match: [VERIFY_TOKEN_PATTERN, 'publicVerifyToken must be 32-64 lowercase hex'],
    },
    /** Digest of the latest audit event; compared against a live recomputation. */
    chainHead: {
      type: String,
      default: null,
      match: [HASH_PATTERN, 'chainHead must be a 64-character lowercase hex digest'],
    },
    /**
     * HMAC-SHA256 over { shipmentId, lastEventSeq, chainHead }. Proves the head
     * was produced by a holder of the signing key, so a rewritten chain that
     * happens to verify internally still fails the head check.
     */
    chainHeadSignature: {
      type: String,
      default: null,
      match: [
        HASH_PATTERN,
        'chainHeadSignature must be a 64-character lowercase hex digest',
      ],
    },
    lastEventSeq: {
      type: Number,
      default: 0,
      min: 0,
      validate: {
        validator: Number.isInteger,
        message: 'lastEventSeq must be an integer',
      },
    },
  },
  { timestamps: true }
);

shipmentSchema.index({ supplier: 1, createdAt: -1 });
shipmentSchema.index({ status: 1, createdAt: -1 });

const Shipment =
  mongoose.models.Shipment || mongoose.model('Shipment', shipmentSchema);

module.exports = Shipment;
module.exports.SHIPMENT_STATUSES = SHIPMENT_STATUSES;
