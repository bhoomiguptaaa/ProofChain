'use strict';

const crypto = require('crypto');

const AuditEvent = require('../models/AuditEvent');
const { EVENT_TYPES, GENESIS_HASH } = require('../models/AuditEvent');
const { canonicalize, sha256Hex } = require('../utils/canonicalJson');

const DUPLICATE_KEY_ERROR = 11000;
const MAX_APPEND_ATTEMPTS = 3;
const MIN_SECRET_LENGTH = 32;
const SIGNATURE_ALGORITHM = 'HMAC-SHA256';

/**
 * Secret used to sign chain heads. createApp() injects the validated config
 * value once at startup; the env fallbacks keep CLI scripts (the demo seeder)
 * working when they call the services directly.
 */
let configuredSignatureSecret = null;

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
 * Freezes an optional caller-supplied event time. Seeded histories pass an
 * explicit, already-past instant so their timelines read realistically; the
 * exact Date is then hashed and stored, so verification still matches.
 *
 * @param {Date | string | undefined | null} value
 * @returns {Date}
 */
function normaliseTimestamp(value) {
  if (value === undefined || value === null) {
    return new Date();
  }

  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      throw new TypeError('timestamp must be a valid Date');
    }

    return new Date(value.getTime());
  }

  if (typeof value === 'string') {
    const parsed = new Date(value);

    if (Number.isNaN(parsed.getTime())) {
      throw new TypeError(`Invalid timestamp: ${value}`);
    }

    return parsed;
  }

  throw new TypeError('timestamp must be a Date or an ISO-8601 string');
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
 *   timestamp?: Date | string,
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
  timestamp: timestampInput,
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

  // One Date instance for the digest, the stored document and any retry, so the
  // millisecond value cannot drift between hashing and persistence.
  const timestamp = normaliseTimestamp(timestampInput);

  for (let attempt = 1; attempt <= MAX_APPEND_ATTEMPTS; attempt += 1) {
    const previous = await AuditEvent.findOne({ shipment: shipmentId })
      .sort({ seq: -1 })
      .lean();

    const seq = previous ? previous.seq + 1 : 1;
    const prevHash = previous ? previous.hash : GENESIS_HASH;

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
 * Injects the chain-head signing key. Called once by createApp with
 * `config.HMAC_SECRET` (which config/env falls back to JWT_SECRET).
 *
 * @param {string} secret
 * @returns {string} the accepted secret
 */
function setSignatureSecret(secret) {
  if (typeof secret !== 'string' || secret.length < MIN_SECRET_LENGTH) {
    throw new TypeError(
      `setSignatureSecret requires a secret of at least ${MIN_SECRET_LENGTH} characters`
    );
  }

  configuredSignatureSecret = secret;

  return configuredSignatureSecret;
}

/** Configured key, then HMAC_SECRET, then JWT_SECRET. Throws when absent. */
function signatureSecret() {
  const secret =
    configuredSignatureSecret || process.env.HMAC_SECRET || process.env.JWT_SECRET;

  if (typeof secret !== 'string' || secret.length === 0) {
    throw new Error(
      'No chain-head signing secret is configured; set HMAC_SECRET or JWT_SECRET'
    );
  }

  return secret;
}

/**
 * The exact tuple a head signature covers. Keeping it this small means the
 * signature cannot be replayed onto a different shipment or sequence.
 */
function chainHeadFields({ shipmentId, lastEventSeq, chainHead } = {}) {
  if (shipmentId === undefined || shipmentId === null || String(shipmentId) === '') {
    throw new TypeError('signChainHead requires a shipmentId');
  }

  if (!Number.isInteger(lastEventSeq) || lastEventSeq < 0) {
    throw new TypeError('signChainHead requires a non-negative integer lastEventSeq');
  }

  if (typeof chainHead !== 'string' || chainHead.length === 0) {
    throw new TypeError('signChainHead requires a chainHead');
  }

  return {
    shipmentId: String(shipmentId),
    lastEventSeq,
    chainHead,
  };
}

/**
 * HMAC-SHA256 over the canonical JSON of { shipmentId, lastEventSeq, chainHead }.
 *
 * @param {{ shipmentId: unknown, lastEventSeq: number, chainHead: string }} fields
 * @returns {string} 64-character lowercase hex signature
 */
function signChainHead(fields) {
  const payload = canonicalize(chainHeadFields(fields));

  return crypto
    .createHmac('sha256', signatureSecret())
    .update(payload, 'utf8')
    .digest('hex');
}

/**
 * Constant-time check of a stored head signature against the same tuple.
 * Any malformed input, missing key or mismatch is simply `false`.
 *
 * @param {{
 *   shipmentId: unknown,
 *   lastEventSeq: number,
 *   chainHead: string,
 *   signature?: string | null,
 *   chainHeadSignature?: string | null,
 * }} fields
 * @returns {boolean}
 */
function verifyChainHeadSignature(fields) {
  const signature =
    fields && (fields.signature ?? fields.chainHeadSignature ?? null);

  if (typeof signature !== 'string' || !/^[0-9a-f]{64}$/.test(signature)) {
    return false;
  }

  let expected;

  try {
    expected = signChainHead(fields);
  } catch {
    return false;
  }

  const provided = Buffer.from(signature, 'hex');
  const computed = Buffer.from(expected, 'hex');

  return provided.length === computed.length && crypto.timingSafeEqual(provided, computed);
}

/**
 * Convenience wrapper for a stored shipment document.
 *
 * @param {{ _id: unknown, lastEventSeq: number, chainHead: string | null, chainHeadSignature: string | null }} shipment
 * @returns {boolean}
 */
function verifyShipmentHeadSignature(shipment) {
  if (!shipment || !shipment.chainHead) {
    return false;
  }

  return verifyChainHeadSignature({
    shipmentId: shipment._id,
    lastEventSeq: shipment.lastEventSeq,
    chainHead: shipment.chainHead,
    signature: shipment.chainHeadSignature,
  });
}

/**
 * Moves a shipment's cached tip to a newly appended event and signs it.
 * Mutates the document without saving; the caller owns persistence so a
 * mutation and its chain event land in one save.
 *
 * @param {object} shipment mongoose document
 * @param {{ hash: string, seq: number }} event
 * @returns {object} the same shipment
 */
function applyChainTip(shipment, event) {
  if (!shipment) {
    throw new TypeError('applyChainTip requires a shipment');
  }

  if (!event || typeof event.hash !== 'string' || !Number.isInteger(event.seq)) {
    throw new TypeError('applyChainTip requires an audit event with hash and seq');
  }

  shipment.chainHead = event.hash;
  shipment.lastEventSeq = event.seq;
  shipment.chainHeadSignature = signChainHead({
    shipmentId: shipment._id,
    lastEventSeq: event.seq,
    chainHead: event.hash,
  });

  return shipment;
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
  setSignatureSecret,
  signChainHead,
  verifyChainHeadSignature,
  verifyShipmentHeadSignature,
  applyChainTip,
  SIGNATURE_ALGORITHM,
};
