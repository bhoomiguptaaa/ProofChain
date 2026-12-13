'use strict';

const crypto = require('crypto');
const fs = require('fs/promises');
const path = require('path');

const mongoose = require('mongoose');

const Evidence = require('../models/Evidence');
const { appendEvent, applyChainTip } = require('./auditChain.service');
const { getShipmentById } = require('./shipment.service');
const { assertAllowedFileType } = require('../middleware/upload');
const { AppError } = require('../middleware/errorHandler');

/** server/uploads fallback root for legacy disk-backed rows. */
const DEFAULT_UPLOAD_DIR = path.resolve(__dirname, '..', '..', 'uploads');

function resolveUploadDir(explicit) {
  return path.resolve(explicit || process.env.UPLOAD_DIR || DEFAULT_UPLOAD_DIR);
}

/** Strips directories and control characters so a name cannot escape the root. */
function sanitizeFileName(name) {
  const base = path.basename(String(name || ''));
  const cleaned = base
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[\\/]/g, '')
    .trim()
    .slice(0, 200);

  return cleaned || 'evidence';
}

function evidenceNotFound() {
  return new AppError('Evidence not found', 404, { code: 'EVIDENCE_NOT_FOUND' });
}

/** Normalises a stored Buffer or BSON Binary value into a Node Buffer. */
function toBuffer(value) {
  if (!value) {
    return null;
  }

  if (Buffer.isBuffer(value)) {
    return value;
  }

  if (Buffer.isBuffer(value.buffer)) {
    return value.buffer;
  }

  if (value instanceof Uint8Array) {
    return Buffer.from(value);
  }

  return null;
}

/**
 * Stores one evidence file directly in MongoDB, hashes its bytes, and appends
 * `EVIDENCE_UPLOADED` with that digest. A failure after creating the record
 * removes it so a retry starts clean.
 *
 * @param {{ id: string, role: string }} actor
 * @param {string} shipmentId
 * @param {{ buffer: Buffer, size?: number, mimetype?: string, originalname?: string }} file
 * @param {string} [caption]
 * @param {{ eventTimestamp?: Date | string }} [options]
 *   `eventTimestamp` is programmatic only (seed data), never a request body.
 * @returns {Promise<object>} the created Evidence document
 */
async function uploadEvidence(actor, shipmentId, file, caption = '', options = {}) {
  // Enforces existence and supplier scoping (404 for anything out of scope).
  const shipment = await getShipmentById(actor, shipmentId);

  const mimeType = assertAllowedFileType(file);

  const captionText = typeof caption === 'string' ? caption.trim() : '';

  if (captionText.length > 300) {
    throw new AppError('Request validation failed', 400, {
      code: 'VALIDATION_ERROR',
      details: { caption: 'caption must be at most 300 characters' },
    });
  }

  const fileBuffer = Buffer.isBuffer(file.buffer) ? file.buffer : Buffer.from(file.buffer);
  const sha256 = crypto.createHash('sha256').update(fileBuffer).digest('hex');

  let evidence = null;

  try {
    evidence = await Evidence.create({
      shipment: shipment._id,
      uploadedBy: actor.id,
      originalName: sanitizeFileName(file.originalname),
      mimeType,
      sizeBytes: fileBuffer.length,
      data: fileBuffer,
      sha256,
      caption: captionText,
    });

    const event = await appendEvent({
      shipmentId: shipment._id,
      eventType: 'EVIDENCE_UPLOADED',
      actorId: actor.id,
      actorRole: actor.role,
      fileHash: sha256,
      payload: {
        evidenceId: String(evidence._id),
        fileName: evidence.originalName,
        mimeType: evidence.mimeType,
        sizeBytes: evidence.sizeBytes,
        caption: evidence.caption,
        sha256,
      },
      timestamp: options.eventTimestamp,
    });

    evidence.auditEvent = event._id;
    await evidence.save();

    applyChainTip(shipment, event);
    await shipment.save();

    return evidence;
  } catch (err) {
    if (evidence && evidence._id) {
      await Evidence.deleteOne({ _id: evidence._id }).catch(() => {});
    }

    throw err;
  }
}

/**
 * Evidence metadata for a shipment the actor may see. `data` is excluded by
 * default (`select: false`) so listing stays lightweight.
 *
 * @returns {Promise<object[]>} newest first
 */
async function listEvidence(actor, shipmentId) {
  const shipment = await getShipmentById(actor, shipmentId);

  return Evidence.find({ shipment: shipment._id }).sort({ createdAt: -1 });
}

/**
 * Loads one evidence record together with its bytes (`data` Buffer from MongoDB,
 * or a legacy disk path fallback if `data` is absent on older rows). Both the
 * evidence and its shipment must be visible to the actor.
 *
 * @returns {Promise<{ evidence: object, data: Buffer | null, absolutePath: string | null }>}
 */
async function getEvidenceFile(actor, evidenceId) {
  if (!mongoose.isValidObjectId(evidenceId)) {
    throw evidenceNotFound();
  }

  const evidence = await Evidence.findById(evidenceId).select('+data +storagePath');

  if (!evidence) {
    throw evidenceNotFound();
  }

  // Re-checks supplier ownership through the shipment.
  await getShipmentById(actor, evidence.shipment);

  const data = toBuffer(evidence.data);

  if (data && data.length > 0) {
    return { evidence, data, absolutePath: null };
  }

  if (!evidence.storagePath) {
    throw new AppError('The stored file is missing', 404, {
      code: 'EVIDENCE_FILE_MISSING',
    });
  }

  const absolutePath = path.join(
    resolveUploadDir(),
    path.basename(evidence.storagePath)
  );

  try {
    await fs.access(absolutePath);
  } catch {
    throw new AppError('The stored file is missing', 404, {
      code: 'EVIDENCE_FILE_MISSING',
    });
  }

  return { evidence, data: null, absolutePath };
}

module.exports = {
  uploadEvidence,
  listEvidence,
  getEvidenceFile,
  resolveUploadDir,
  DEFAULT_UPLOAD_DIR,
};
