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
 * Metadata for one uploaded file. The bytes live on disk; this document binds
 * them to a shipment and to the `EVIDENCE_UPLOADED` audit event whose digest
 * covers `sha256`, so the chain commits to the exact file content.
 *
 * `storagePath` is kept server-side only (see `toJSON`): it is a filename
 * relative to the upload root, never an absolute path from the client.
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
    /** Filename under the upload root. Never exposed through the API. */
    storagePath: {
      type: String,
      required: true,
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
