'use strict';

const mongoose = require('mongoose');

const EVENT_TYPES = [
  'PO_CREATED',
  'SHIPMENT_CREATED',
  'SHIPMENT_DISPATCHED',
  'SHIPMENT_DELIVERED',
  'SUPPLIER_CLAIM_RECORDED',
  'RECEIPT_RECORDED',
  'DISCREPANCY_DETECTED',
  'DISPUTE_OPENED',
  'DISPUTE_COMMENT',
  'STATUS_CHANGED',
  'RESOLVED',
  'DISPUTE_STATUS_CHANGED',
  'DISPUTE_COMMENTED',
  'EVIDENCE_ATTACHED',
  'EVIDENCE_UPLOADED',
  'SHIPMENT_CLOSED',
];

const ROLE_NAMES = ['procurement', 'warehouse', 'supplier', 'admin'];

const HASH_PATTERN = /^[0-9a-f]{64}$/;
const GENESIS_HASH = 'GENESIS';

/**
 * One link of a shipment's hash chain.
 *
 * Documents are inserted once and never updated: there is no `updatedAt`, and
 * every field that participates in the digest is required so a partially
 * written event cannot be mistaken for a valid one.
 */
const auditEventSchema = new mongoose.Schema(
  {
    shipment: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Shipment',
      required: true,
      index: true,
    },
    seq: {
      type: Number,
      required: true,
      min: 1,
      validate: {
        validator: Number.isInteger,
        message: 'seq must be an integer',
      },
    },
    eventType: {
      type: String,
      required: true,
      enum: EVENT_TYPES,
    },
    /** Null only for events the system generates itself. */
    actor: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    /** Role the actor held at the time of the event; null for system events. */
    actorRole: {
      type: String,
      enum: [...ROLE_NAMES, null],
      default: null,
    },
    /** Frozen at creation; serialised as ISO-8601 UTC with milliseconds. */
    timestamp: {
      type: Date,
      required: true,
    },
    payload: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
    /** SHA-256 of an evidence file referenced by this event, when applicable. */
    fileHash: {
      type: String,
      default: null,
      match: [HASH_PATTERN, 'fileHash must be a 64-character lowercase hex digest'],
    },
    prevHash: {
      type: String,
      required: true,
      validate: {
        validator: (value) => value === GENESIS_HASH || HASH_PATTERN.test(value),
        message: 'prevHash must be "GENESIS" or a 64-character lowercase hex digest',
      },
    },
    hash: {
      type: String,
      required: true,
      match: [HASH_PATTERN, 'hash must be a 64-character lowercase hex digest'],
    },
    /**
     * Demo-only: the original payload stashed by the tamper endpoint so the
     * restore endpoint can put it back verbatim. Excluded from the digest, so it
     * never influences verification. Null on every real event.
     */
    tamperedBackup: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
  },
  // No timestamps: the chain owns time via `timestamp`, and an `updatedAt`
  // would suggest these documents are mutable.
  { versionKey: false }
);

// One slot per sequence number per shipment. This is the backstop that keeps a
// concurrent append from forking the chain.
auditEventSchema.index({ shipment: 1, seq: 1 }, { unique: true });
auditEventSchema.index({ shipment: 1, timestamp: 1 });
auditEventSchema.index({ hash: 1 });

const AuditEvent =
  mongoose.models.AuditEvent || mongoose.model('AuditEvent', auditEventSchema);

module.exports = AuditEvent;
module.exports.EVENT_TYPES = EVENT_TYPES;
module.exports.GENESIS_HASH = GENESIS_HASH;
