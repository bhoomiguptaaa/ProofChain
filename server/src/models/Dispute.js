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
  'replacement',
  'write_off',
  'claim_rejected',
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
    /**
     * Settled amount in whole currency units (0 when nothing was recovered).
     * Null until the dispute is resolved.
     */
    resolutionAmount: {
      type: Number,
      default: null,
      min: 0,
      validate: {
        validator: (value) =>
          value === null || (Number.isFinite(value) && value >= 0),
        message: 'resolutionAmount must be a finite number of 0 or more',
      },
    },
    resolvedAt: { type: Date, default: null },
    comments: { type: [disputeCommentSchema], default: [] },
  },
  { timestamps: true }
);

disputeSchema.index({ shipment: 1, status: 1 });
disputeSchema.index({ status: 1, createdAt: -1 });

// The UI still asks for integer minor units; derive them so the resolved amount
// is serialised once, from `resolutionAmount`, and cannot drift.
disputeSchema.virtual('resolvedAmountCents').get(function resolvedAmountCents() {
  return Number.isFinite(this.resolutionAmount)
    ? Math.round(this.resolutionAmount * 100)
    : null;
});

disputeSchema.set('toJSON', { virtuals: true });

const Dispute = mongoose.models.Dispute || mongoose.model('Dispute', disputeSchema);

module.exports = Dispute;
module.exports.DISPUTE_STATUSES = DISPUTE_STATUSES;
module.exports.RESOLUTION_OUTCOMES = RESOLUTION_OUTCOMES;
