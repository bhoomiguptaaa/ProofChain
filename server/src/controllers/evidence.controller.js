'use strict';

const {
  uploadEvidence,
  listEvidence,
  getEvidenceFile,
} = require('../services/evidence.service');

/** Forwards rejected promises to the central error handler. */
function asyncHandler(handler) {
  return function wrapped(req, res, next) {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}

/** Keeps a download filename to characters that are safe inside a header. */
function headerSafeName(name) {
  const cleaned = String(name || '')
    .replace(/[^A-Za-z0-9._ -]/g, '_')
    .replace(/["\\]/g, '')
    .trim()
    .slice(0, 200);

  return cleaned || 'evidence';
}

function createEvidenceController() {
  return {
    upload: asyncHandler(async (req, res) => {
      const evidence = await uploadEvidence(
        req.user,
        req.params.id,
        req.file,
        req.body ? req.body.caption : ''
      );

      return res.status(201).json({ evidence });
    }),

    list: asyncHandler(async (req, res) => {
      const evidence = await listEvidence(req.user, req.params.id);

      return res.status(200).json({ evidence });
    }),

    download: asyncHandler(async (req, res, next) => {
      const { evidence, data, absolutePath } = await getEvidenceFile(
        req.user,
        req.params.id
      );

      res.setHeader('Content-Type', evidence.mimeType);
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${headerSafeName(evidence.originalName)}"`
      );
      res.setHeader('X-Content-Type-Options', 'nosniff');

      if (data) {
        res.setHeader('Content-Length', data.length);
        return res.status(200).send(data);
      }

      return res.sendFile(absolutePath, (err) => {
        if (err && !res.headersSent) {
          next(err);
        }
      });
    }),
  };
}

module.exports = { createEvidenceController, headerSafeName };
