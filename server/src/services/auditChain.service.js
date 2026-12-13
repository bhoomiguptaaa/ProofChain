'use strict';

const AuditEvent = require('../models/AuditEvent');
const { EVENT_TYPES, GENESIS_HASH } = require('../models/AuditEvent');
const { sha256Hex } = require('../utils/canonicalJson');

const DUPLICATE_KEY_ERROR = 11000;
const MAX_APPEND_ATTEMPTS = 3;

/**
 * The exact fields covered by a digest (docs/architecture.md §4). Anything not
 * listed here — `_id`, `__v`, derived display data — is deliberately excluded so
 * a digest depends only on the event's meaning.
 */
function digestFields(event) {
  return {
    shipment: String(event.shipment),
    seq: event.seq,
    eventType: event.eventType,
    actor: event.actor ? String(event.actor) : null,
    actorRole: event.actorRole ?? null,
    fileHash: event.fileHash ?? null,
    payload: event.payload ?? {},
    timestamp: toIsoString(event.timestamp),
    prevHash: event.prevHash,
  };
}

/** Accepts a Date or an ISO string and always yields the digest's ISO form. */
function toIsoString(value) {
  if (value instanceof Date) {
    return value.toISOString();
  }

  if (typeof value === 'string') {
    const parsed = new Date(value);

    if (Number.isNaN(parsed.getTime())) {
      throw new TypeError(`Invalid timestamp: ${value}`);
    }

    return parsed.toISOString();
  }

  throw new TypeError('timestamp must be a Date or an ISO-8601 string');
}

/**
 * SHA-256 over the canonical JSON of an event's digest fields.
 *
 * @param {{
 *   shipment: unknown,
 *   seq: number,
 *   eventType: string,
 *   actor?: unknown,
 *   actorRole?: string | null,
 *   payload?: unknown,
 *   fileHash?: string | null,
 *   timestamp: Date | string,
 *   prevHash: string,
 * }} eventFields
 * @returns {string} 64-character lowercase hex digest
 */
function computeEventHash(eventFields) {
  return sha256Hex(digestFields(eventFields));
}

/**
 * Appends one event to a shipment's chain.
 *
 * `seq` comes from the highest existing event, so callers never supply it. The
 * unique `{ shipment, seq }` index rejects a concurrent duplicate, in which case
 * the whole append is retried with a freshly read sequence — no multi-document
 * transaction is required, so this works on a standalone MongoDB.
 *
 * @param {{
 *   shipmentId: unknown,
 *   eventType: string,
 *   actorId?: unknown | null,
 *   actorRole?: string | null,
 *   payload?: object,
 *   fileHash?: string | null,
 * }} input
 * @returns {Promise<object>} the created AuditEvent document
 */
async function appendEvent({
  shipmentId,
  eventType,
  actorId = null,
  actorRole = null,
  payload = {},
  fileHash = null,
} = {}) {
  if (shipmentId === undefined || shipmentId === null || String(shipmentId) === '') {
    throw new TypeError('appendEvent requires a shipmentId');
  }

  if (!EVENT_TYPES.includes(eventType)) {
    throw new TypeError(
      `Unsupported eventType "${eventType}"; expected one of ${EVENT_TYPES.join(', ')}`
    );
  }

  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new TypeError('payload must be a plain object');
  }

  for (let attempt = 1; attempt <= MAX_APPEND_ATTEMPTS; attempt += 1) {
    const previous = await AuditEvent.findOne({ shipment: shipmentId })
      .sort({ seq: -1 })
      .lean();

    const seq = previous ? previous.seq + 1 : 1;
    const prevHash = previous ? previous.hash : GENESIS_HASH;

    // One Date instance for both the digest and the stored document, so the
    // millisecond value cannot drift between hashing and persistence.
    const timestamp = new Date();

    const hash = computeEventHash({
      shipment: shipmentId,
      seq,
      eventType,
      actor: actorId,
      actorRole,
      payload,
      fileHash,
      timestamp,
      prevHash,
    });

    try {
      return await AuditEvent.create({
        shipment: shipmentId,
        seq,
        eventType,
        actor: actorId || null,
        actorRole: actorRole || null,
        timestamp,
        payload,
        fileHash: fileHash || null,
        prevHash,
        hash,
      });
    } catch (err) {
      // A concurrent append took this sequence number; re-read and retry.
      if (err && err.code === DUPLICATE_KEY_ERROR && attempt < MAX_APPEND_ATTEMPTS) {
        continue;
      }

      throw err;
    }
  }

  throw new Error('appendEvent exhausted its retries without writing an event');
}

/**
 * Recomputes a shipment's chain from stored events. Read-only: it never repairs
 * or rewrites anything.
 *
 * @param {unknown} shipmentId
 * @returns {Promise<{
 *   valid: boolean,
 *   totalEvents: number,
 *   firstBrokenSeq: number | null,
 *   reason: string | null,
 *   headHash?: string,
 * }>}
 */
async function verifyChain(shipmentId) {
  if (shipmentId === undefined || shipmentId === null || String(shipmentId) === '') {
    throw new TypeError('verifyChain requires a shipmentId');
  }

  const events = await AuditEvent.find({ shipment: shipmentId })
    .sort({ seq: 1 })
    .lean();

  if (events.length === 0) {
    return {
      valid: false,
      totalEvents: 0,
      firstBrokenSeq: null,
      reason: 'NO_EVENTS',
    };
  }

  let expectedSeq = 1;
  let expectedPrevHash = GENESIS_HASH;

  for (const event of events) {
    if (event.seq !== expectedSeq) {
      return broken(events, expectedSeq, 'SEQ_GAP');
    }

    if (event.prevHash !== expectedPrevHash) {
      return broken(events, event.seq, 'PREV_HASH_MISMATCH');
    }

    let recomputed;

    try {
      recomputed = computeEventHash(event);
    } catch {
      // A stored event with an unparseable timestamp or unserialisable payload
      // cannot have been produced by appendEvent, so the chain is broken here.
      return broken(events, event.seq, 'HASH_MISMATCH');
    }

    if (recomputed !== event.hash) {
      return broken(events, event.seq, 'HASH_MISMATCH');
    }

    expectedPrevHash = event.hash;
    expectedSeq += 1;
  }

  return {
    valid: true,
    totalEvents: events.length,
    firstBrokenSeq: null,
    reason: null,
    headHash: expectedPrevHash,
  };
}

function broken(events, firstBrokenSeq, reason) {
  return {
    valid: false,
    totalEvents: events.length,
    firstBrokenSeq,
    reason,
  };
}

module.exports = {
  appendEvent,
  computeEventHash,
  verifyChain,
  digestFields,
};
