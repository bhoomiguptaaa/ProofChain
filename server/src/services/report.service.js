'use strict';

const PDFDocument = require('pdfkit');

const Dispute = require('../models/Dispute');
const Evidence = require('../models/Evidence');
const {
  getShipmentById,
  getTimeline,
  verifyShipmentChain,
} = require('./shipment.service');

const MARGIN = 50;
const PAGE_BOTTOM = 760;
const CONTENT_WIDTH = 495;

const ITEM_COLUMNS = [
  { key: 'sku', label: 'SKU', width: 70 },
  { key: 'name', label: 'Name', width: 120 },
  { key: 'orderedQty', label: 'Ordered', width: 48 },
  { key: 'receivedQty', label: 'Received', width: 50 },
  { key: 'damagedQty', label: 'Damaged', width: 50 },
  { key: 'missingQty', label: 'Missing', width: 46 },
  { key: 'unitPriceCents', label: 'Unit Price', width: 52 },
  { key: 'exposure', label: 'Financial Exposure', width: 59 },
];

const EVENT_COLUMNS = [
  { key: 'seq', label: 'Seq', width: 28 },
  { key: 'eventType', label: 'Event', width: 140 },
  { key: 'actorRole', label: 'Actor role', width: 70 },
  { key: 'timestamp', label: 'Timestamp (UTC)', width: 115 },
  { key: 'hash', label: 'Hash (truncated)', width: 142 },
];

function formatTimestamp(value) {
  if (!value) {
    return '-';
  }

  const date = value instanceof Date ? value : new Date(value);

  return Number.isNaN(date.getTime()) ? '-' : date.toISOString();
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) {
    return '-';
  }

  return bytes >= 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${bytes} B`;
}

/** Human labels for the four resolution outcomes recorded on RESOLVED. */
const RESOLUTION_OUTCOME_LABELS = {
  credit_note: 'Credit Note',
  replacement: 'Replacement',
  write_off: 'Write-off',
  claim_rejected: 'Claim Rejected',
};

function formatOutcome(value) {
  if (!value) {
    return '-';
  }

  return RESOLUTION_OUTCOME_LABELS[value] || String(value);
}

/** `resolutionAmount` is in whole currency units, unlike the cent fields. */
function formatResolutionAmount(amount) {
  if (!Number.isFinite(amount)) {
    return '-';
  }

  return `$${amount.toFixed(2)}`;
}

function truncateHash(hash) {
  if (!hash) {
    return '-';
  }

  return hash.length > 18 ? `${hash.slice(0, 18)}...` : hash;
}

/** Filenames must survive headers and every filesystem. */
function reportFileName(poNumber) {
  const safe = String(poNumber)
    .replace(/[^A-Za-z0-9._-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60);

  return `proofchain-${safe || 'shipment'}-report.pdf`;
}

function sectionTitle(doc, text) {
  if (doc.y > PAGE_BOTTOM) {
    doc.addPage();
  }

  doc.moveDown(0.8);
  doc.font('Helvetica-Bold').fontSize(12).fillColor('#0f172a').text(text);
  doc.moveDown(0.4);
  doc.font('Helvetica').fontSize(9).fillColor('#111111');
}

function drawTableHeader(doc, columns) {
  let x = MARGIN;

  doc.font('Helvetica-Bold').fontSize(8);

  for (const column of columns) {
    doc.text(column.label, x, doc.y, {
      width: column.width - 4,
      height: 12,
      ellipsis: true,
    });
    x += column.width;
  }

  doc.moveDown(0.2);
  doc
    .moveTo(MARGIN, doc.y)
    .lineTo(MARGIN + CONTENT_WIDTH, doc.y)
    .strokeColor('#cbd5e1')
    .stroke();
  doc.moveDown(0.2);
}

function drawTableRow(doc, columns, row) {
  if (doc.y > PAGE_BOTTOM) {
    doc.addPage();
    drawTableHeader(doc, columns);
  }

  const y = doc.y;
  let x = MARGIN;

  doc.font('Helvetica').fontSize(8);

  for (const column of columns) {
    doc.text(String(row[column.key] ?? '-'), x, y, {
      width: column.width - 4,
      height: 12,
      ellipsis: true,
    });
    x += column.width;
  }

  doc.y = y + 14;
}

/**
 * Renders the whole report into a Buffer. Everything is drawn top-down with a
 * single cursor (`doc.y`) and simple page breaks, so a long dispute history or
 * a large evidence set cannot overflow the page.
 */
function renderPdf({ shipment, dispute, evidence, events, verification }) {
  const supplier = shipment.supplier || {};
  const creator = shipment.createdBy || {};

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margin: MARGIN,
      info: {
        Title: `ProofChain report ${shipment.poNumber}`,
        Author: 'ProofChain',
      },
    });

    const chunks = [];
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    // Header -------------------------------------------------------------
    doc.font('Helvetica-Bold').fontSize(17).fillColor('#0f172a');
    doc.text('ProofChain Discrepancy & Audit Report');
    doc.moveDown(0.5);

    doc.font('Helvetica').fontSize(9).fillColor('#111111');
    doc.text(`PO number: ${shipment.poNumber}`);
    doc.text(`Shipment status: ${shipment.status}`);
    doc.text(`Supplier: ${supplier.name || '-'} (${supplier.email || '-'})`);
    doc.text(`Created by: ${creator.name || '-'} (${creator.email || '-'})`);
    doc.text(`Received at: ${formatTimestamp(shipment.receivedAt)}`);
    doc.moveDown(0.4);

    doc
      .font('Helvetica-Bold')
      .fontSize(10)
      .fillColor(verification.valid ? '#166534' : '#991b1b')
      .text(`Chain integrity: ${verification.valid ? 'VALID' : 'BROKEN'}`);

    doc.font('Courier').fontSize(7.5).fillColor('#334155');
    doc.text(
      `Head hash: ${verification.headHash || shipment.chainHead || '(none)'}`,
      { width: CONTENT_WIDTH }
    );

    if (!verification.valid) {
      doc
        .font('Helvetica')
        .fontSize(8.5)
        .fillColor('#991b1b')
        .text(
          `Reason: ${verification.reason || 'UNKNOWN'}; first broken seq: ${
            verification.firstBrokenSeq ?? '-'
          }; events examined: ${verification.totalEvents}`
        );
    }

    doc.fillColor('#111111');

    // Line items ---------------------------------------------------------
    sectionTitle(doc, 'Line items');
    doc.fontSize(7).fillColor('#475569').text('Amounts are in minor currency units (cents).');
    doc.moveDown(0.3);
    doc.fillColor('#111111');

    drawTableHeader(doc, ITEM_COLUMNS);

    let totalExposure = 0;

    for (const item of shipment.items) {
      const exposure = (item.missingQty + item.damagedQty) * item.unitPriceCents;
      totalExposure += exposure;

      drawTableRow(doc, ITEM_COLUMNS, {
        sku: item.sku,
        name: item.name,
        orderedQty: item.orderedQty,
        receivedQty: item.receivedQty,
        damagedQty: item.damagedQty,
        missingQty: item.missingQty,
        unitPriceCents: item.unitPriceCents,
        exposure,
      });
    }

    doc.moveDown(0.3);
    doc.font('Helvetica-Bold').fontSize(8.5);
    doc.text(`Total financial exposure: ${totalExposure} cents`);

    // Dispute ------------------------------------------------------------
    if (dispute) {
      sectionTitle(doc, 'Dispute');
      doc.font('Helvetica').fontSize(9);
      doc.text(`Status: ${dispute.status}`);
      doc.text(`Opened at: ${formatTimestamp(dispute.createdAt)}`);
      doc.text(`Summary: ${dispute.summary || '-'}`);
      doc.text(
        `Shortage: ${dispute.shortageQty} | Damaged: ${dispute.damagedQty} | Exposure: ${
          dispute.financialExposureCents
        } cents`
      );

      // Only a closed dispute has a negotiated outcome to report.
      if (dispute.status === 'resolved') {
        doc.moveDown(0.3);
        doc.font('Helvetica-Bold').fontSize(9).text('Resolution');
        doc.font('Helvetica').fontSize(9);
        doc.text(`Resolution Outcome: ${formatOutcome(dispute.resolutionOutcome)}`);
        doc.text(
          `Resolution Amount: ${formatResolutionAmount(dispute.resolutionAmount)}`
        );
        doc.text(`Resolved at: ${formatTimestamp(dispute.resolvedAt)}`);
      }

      if (dispute.comments && dispute.comments.length > 0) {
        doc.moveDown(0.5);
        doc.font('Helvetica-Bold').fontSize(9).text('Comments');
        doc.moveDown(0.3);

        for (const comment of dispute.comments) {
          if (doc.y > PAGE_BOTTOM) {
            doc.addPage();
          }

          doc
            .font('Helvetica-Bold')
            .fontSize(8)
            .text(
              `${comment.authorRole || 'system'} - ${formatTimestamp(comment.createdAt)}`
            );
          doc
            .font('Helvetica')
            .fontSize(8.5)
            .text(comment.message, { width: CONTENT_WIDTH });
          doc.moveDown(0.35);
        }
      }
    }

    // Evidence -----------------------------------------------------------
    sectionTitle(doc, 'Evidence');

    if (evidence.length === 0) {
      doc.font('Helvetica').fontSize(8.5).text('No evidence files were uploaded.');
    } else {
      for (const file of evidence) {
        if (doc.y > PAGE_BOTTOM) {
          doc.addPage();
        }

        doc
          .font('Helvetica-Bold')
          .fontSize(8.5)
          .text(`${file.originalName} (${file.mimeType}, ${formatBytes(file.sizeBytes)})`);
        doc
          .font('Courier')
          .fontSize(7)
          .fillColor('#334155')
          .text(`SHA-256: ${file.sha256}`, { width: CONTENT_WIDTH });
        doc.fillColor('#111111').moveDown(0.35);
      }
    }

    // Timeline -----------------------------------------------------------
    sectionTitle(doc, 'Audit timeline');
    drawTableHeader(doc, EVENT_COLUMNS);

    for (const event of events) {
      drawTableRow(doc, EVENT_COLUMNS, {
        seq: event.seq,
        eventType: event.eventType,
        actorRole: event.actorRole || 'system',
        timestamp: formatTimestamp(event.timestamp),
        hash: truncateHash(event.hash),
      });
    }

    doc.end();
  });
}

/**
 * Builds the PDF for a shipment the actor may see. Supplier scoping is applied
 * by the shipment service, so an out-of-scope shipment is a 404 before any
 * report data is read.
 *
 * @param {{ id: string, role: string }} actor
 * @param {string} shipmentId
 * @returns {Promise<{ buffer: Buffer, fileName: string, poNumber: string }>}
 */
async function generateReport(actor, shipmentId) {
  const shipment = await getShipmentById(actor, shipmentId);

  await shipment.populate([
    { path: 'supplier', select: 'name email' },
    { path: 'createdBy', select: 'name email' },
  ]);

  const [dispute, evidence, events, verification] = await Promise.all([
    Dispute.findOne({ shipment: shipment._id }).lean(),
    Evidence.find({ shipment: shipment._id }).sort({ createdAt: 1 }).lean(),
    getTimeline(actor, shipmentId),
    verifyShipmentChain(actor, shipmentId),
  ]);

  const buffer = await renderPdf({ shipment, dispute, evidence, events, verification });

  return {
    buffer,
    poNumber: shipment.poNumber,
    fileName: reportFileName(shipment.poNumber),
    verification,
  };
}

module.exports = { generateReport, renderPdf, reportFileName };
