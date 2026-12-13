'use strict';

const mongoose = require('mongoose');

const MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
];

const HASH_PATTERN = /^[0-9a-f]{64}$/;
const MAX_FILE_BYTES = 5 * 1024 * 1024;

/**
 * Metadata and bytes for one uploaded file. Bytes are stored directly on the
 * document as a Buffer (`select: false` so list queries stay lightweight),
 * binding the file to a shipment and to the `EVIDENCE_UPLOADED` audit event
 * whose digest covers `sha256`.
 *
 * `storagePath` is retained as an optional legacy field for rows created when
 * files lived on disk; neither `data` nor `storagePath` is ever exposed in JSON.
 */
const evidenceSchema = new mongoose.Schema(
  {
    shipment: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Shipment',
      required: true,
      index: true,
    },
    uploadedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    originalName: {
      type: String,
      required: true,
      trim: true,
      maxlength: 200,
    },
    mimeType: {
      type: String,
      required: true,
      enum: MIME_TYPES,
    },
    sizeBytes: {
      type: Number,
      required: true,
      min: 1,
      max: MAX_FILE_BYTES,
      validate: {
        validator: Number.isInteger,
        message: 'sizeBytes must be an integer',
      },
    },
    /** Raw file bytes stored in MongoDB; omitted from default projections. */
    data: {
      type: Buffer,
      required: true,
      select: false,
    },
    /** Legacy disk filename, kept optional for backwards-compatible reads. */
    storagePath: {
      type: String,
      default: null,
      select: false,
    },
    sha256: {
      type: String,
      required: true,
      match: [HASH_PATTERN, 'sha256 must be a 64-character lowercase hex digest'],
    },
    auditEvent: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'AuditEvent',
      default: null,
    },
    caption: {
      type: String,
      trim: true,
      maxlength: 300,
      default: '',
    },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

evidenceSchema.index({ shipment: 1, createdAt: -1 });
evidenceSchema.index({ sha256: 1 });

evidenceSchema.set('toJSON', {
  transform(doc, ret) {
    delete ret.data;
    delete ret.storagePath;
    delete ret.__v;
    return ret;
  },
});

const Evidence =
  mongoose.models.Evidence || mongoose.model('Evidence', evidenceSchema);

module.exports = Evidence;
module.exports.MIME_TYPES = MIME_TYPES;
module.exports.MAX_FILE_BYTES = MAX_FILE_BYTES;
