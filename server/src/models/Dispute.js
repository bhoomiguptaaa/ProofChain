'use strict';

const mongoose = require('mongoose');

const DISPUTE_STATUSES = [
  'open',
  'supplier_responded',
  'under_review',
  'resolved',
  'escalated',
];

const ROLE_NAMES = ['procurement', 'warehouse', 'supplier', 'admin'];

/** How a dispute was closed. Recorded once, on the RESOLVED chain event. */
const RESOLUTION_OUTCOMES = [
  'credit_note',
  'replacement_shipped',
  'partial_refund',
  'write_off',
  'claim_rejected',
  'settled',
];

const nonNegativeInt = {
  type: Number,
  default: 0,
  min: 0,
  validate: {
    validator: Number.isInteger,
    message: 'must be an integer',
  },
};

/** One append-only comment. No update or delete route exists for these. */
const disputeCommentSchema = new mongoose.Schema(
  {
    author: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    authorRole: {
      type: String,
      enum: [...ROLE_NAMES, null],
      default: null,
    },
    message: {
      type: String,
      required: true,
      trim: true,
      maxlength: 2000,
    },
    createdAt: { type: Date, required: true, default: Date.now },
  },
  { _id: false }
);

const disputeSchema = new mongoose.Schema(
  {
    shipment: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Shipment',
      required: true,
      index: true,
    },
    /** Null when the reconciliation rule opened the dispute automatically. */
    openedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    status: {
      type: String,
      enum: DISPUTE_STATUSES,
      default: 'open',
      index: true,
    },
    summary: { type: String, trim: true, maxlength: 2000, default: '' },
    /** Quantities snapshotted at receipt time; never recomputed later. */
    shortageQty: nonNegativeInt,
    damagedQty: nonNegativeInt,
    financialExposureCents: nonNegativeInt,
    /** Set only when the dispute moves to `resolved`; otherwise null. */
    resolutionOutcome: {
      type: String,
      enum: [...RESOLUTION_OUTCOMES, null],
      default: null,
    },
    /** Negotiated amount in integer minor units. Null when nothing was settled. */
    resolvedAmountCents: {
      type: Number,
      default: null,
      min: 0,
      validate: {
        validator: (value) => value === null || Number.isInteger(value),
        message: 'resolvedAmountCents must be an integer',
      },
    },
    resolvedAt: { type: Date, default: null },
    comments: { type: [disputeCommentSchema], default: [] },
  },
  { timestamps: true }
);

disputeSchema.index({ shipment: 1, status: 1 });
disputeSchema.index({ status: 1, createdAt: -1 });

const Dispute = mongoose.models.Dispute || mongoose.model('Dispute', disputeSchema);

module.exports = Dispute;
module.exports.DISPUTE_STATUSES = DISPUTE_STATUSES;
module.exports.RESOLUTION_OUTCOMES = RESOLUTION_OUTCOMES;
