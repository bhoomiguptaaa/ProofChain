'use strict';

const multer = require('multer');

const { AppError } = require('./errorHandler');

const MAX_FILE_BYTES = 5 * 1024 * 1024;

const ALLOWED_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
];

/**
 * In-memory upload: the buffer is hashed and validated before anything touches
 * the disk, so a rejected file never leaves a stale artefact behind.
 */
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_BYTES, files: 1 },
});

function startsWith(buffer, bytes) {
  if (buffer.length < bytes.length) {
    return false;
  }

  return bytes.every((byte, index) => buffer[index] === byte);
}

function asciiAt(buffer, offset, text) {
  if (buffer.length < offset + text.length) {
    return false;
  }

  return buffer.toString('latin1', offset, offset + text.length) === text;
}

/**
 * Detects a file type from its leading bytes. Returns null for anything that is
 * not one of the four allowed formats — the declared MIME type is never trusted.
 *
 * @param {Buffer} buffer
 * @returns {string | null} detected MIME type
 */
function sniffMimeType(buffer) {
  if (!Buffer.isBuffer(buffer)) {
    return null;
  }

  // JPEG: FF D8 FF
  if (startsWith(buffer, [0xff, 0xd8, 0xff])) {
    return 'image/jpeg';
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (startsWith(buffer, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return 'image/png';
  }

  // WebP: "RIFF" .... "WEBP"
  if (asciiAt(buffer, 0, 'RIFF') && asciiAt(buffer, 8, 'WEBP')) {
    return 'image/webp';
  }

  // PDF: "%PDF-"
  if (asciiAt(buffer, 0, '%PDF-')) {
    return 'application/pdf';
  }

  return null;
}

function invalidFileType(message = 'Unsupported file type') {
  return new AppError(message, 400, { code: 'INVALID_FILE_TYPE' });
}

/**
 * Validates a multer file's bytes. Throws INVALID_FILE_TYPE when the content is
 * not an allowed format, or when the declared type contradicts the bytes.
 *
 * @param {{ buffer?: Buffer, mimetype?: string }} file
 * @returns {string} the detected MIME type
 */
function assertAllowedFileType(file) {
  if (!file || !Buffer.isBuffer(file.buffer) || file.buffer.length === 0) {
    throw invalidFileType('An uploaded file is required');
  }

  const detected = sniffMimeType(file.buffer);

  if (!detected || !ALLOWED_MIME_TYPES.includes(detected)) {
    throw invalidFileType(
      'Only JPEG, PNG, WebP and PDF files are accepted (content is checked, not the filename)'
    );
  }

  const declared = (file.mimetype || '').toLowerCase();
  const declaredIsGeneric =
    declared === '' || declared === 'application/octet-stream' || declared === 'binary/octet-stream';

  if (!declaredIsGeneric && declared !== detected) {
    throw invalidFileType(
      `File content is ${detected} but the declared type was ${declared}`
    );
  }

  return detected;
}

/** Translates multer's own errors into the API's error shape. */
function handleUploadErrors(middleware) {
  return function wrapped(req, res, next) {
    middleware(req, res, (err) => {
      if (!err) {
        return next();
      }

      if (err instanceof multer.MulterError) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          return next(
            new AppError('File is larger than the 5 MB limit', 413, {
              code: 'FILE_TOO_LARGE',
            })
          );
        }

        return next(
          new AppError(err.message || 'Upload failed', 400, { code: 'UPLOAD_ERROR' })
        );
      }

      return next(err);
    });
  };
}

/** Single file in the `file` field, with size and error handling applied. */
const singleFile = handleUploadErrors(upload.single('file'));

module.exports = {
  upload,
  singleFile,
  sniffMimeType,
  assertAllowedFileType,
  MAX_FILE_BYTES,
  ALLOWED_MIME_TYPES,
};
