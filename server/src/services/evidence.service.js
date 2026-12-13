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

/** server/uploads by default; overridable per call or via UPLOAD_DIR. */
const DEFAULT_UPLOAD_DIR = path.resolve(__dirname, '..', '..', 'uploads');

const EXTENSIONS = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
};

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

/**
 * Stores one evidence file, hashes its bytes, and appends `EVIDENCE_UPLOADED`
 * with that digest. A failure after the write removes both the file and the
 * metadata row so a retry starts clean.
 *
 * @param {{ id: string, role: string }} actor
 * @param {string} shipmentId
 * @param {{ buffer: Buffer, size?: number, mimetype?: string, originalname?: string }} file
 * @param {string} [caption]
 * @param {{ uploadDir?: string, eventTimestamp?: Date | string }} [options]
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

  const uploadDir = resolveUploadDir(options.uploadDir);

  const sha256 = crypto.createHash('sha256').update(file.buffer).digest('hex');
  const storagePath = `${crypto.randomUUID()}.${EXTENSIONS[mimeType]}`;
  const absolutePath = path.join(uploadDir, storagePath);

  await fs.mkdir(uploadDir, { recursive: true });
  await fs.writeFile(absolutePath, file.buffer);

  let evidence = null;

  try {
    evidence = await Evidence.create({
      shipment: shipment._id,
      uploadedBy: actor.id,
      originalName: sanitizeFileName(file.originalname),
      mimeType,
      sizeBytes: Buffer.isBuffer(file.buffer) ? file.buffer.length : file.size,
      storagePath,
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
    await fs.unlink(absolutePath).catch(() => {});

    if (evidence && evidence._id) {
      await Evidence.deleteOne({ _id: evidence._id }).catch(() => {});
    }

    throw err;
  }
}

/**
 * Evidence metadata for a shipment the actor may see.
 *
 * @returns {Promise<object[]>} newest first
 */
async function listEvidence(actor, shipmentId) {
  const shipment = await getShipmentById(actor, shipmentId);

  return Evidence.find({ shipment: shipment._id }).sort({ createdAt: -1 });
}

/**
 * Loads one evidence record plus the absolute path of its bytes.
 * Both the evidence and its shipment must be visible to the actor.
 *
 * @returns {Promise<{ evidence: object, absolutePath: string }>}
 */
async function getEvidenceFile(actor, evidenceId) {
  if (!mongoose.isValidObjectId(evidenceId)) {
    throw evidenceNotFound();
  }

  const evidence = await Evidence.findById(evidenceId);

  if (!evidence) {
    throw evidenceNotFound();
  }

  // Re-checks supplier ownership through the shipment.
  await getShipmentById(actor, evidence.shipment);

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

  return { evidence, absolutePath };
}

module.exports = {
  uploadEvidence,
  listEvidence,
  getEvidenceFile,
  resolveUploadDir,
  DEFAULT_UPLOAD_DIR,
};
