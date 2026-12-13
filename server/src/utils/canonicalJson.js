'use strict';

const crypto = require('crypto');

/**
 * Deterministic JSON for hash inputs.
 *
 * Rules (docs/architecture.md §4):
 * - object keys sorted ascending by UTF-16 code unit, recursively
 * - no whitespace
 * - strings NFC-normalised
 * - arrays keep their order
 * - `undefined` object members are omitted; `null` is kept
 *
 * The output is byte-identical for any two objects with the same content, which
 * is what makes a stored digest reproducible on verification.
 */

/** Normalises to NFC when the runtime supports it (all Node versions we target do). */
function normalizeString(value) {
  return value.normalize('NFC');
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object') {
    return false;
  }

  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function canonicalizeNumber(value) {
  if (!Number.isFinite(value)) {
    throw new TypeError(`Cannot canonicalise non-finite number: ${String(value)}`);
  }

  // -0 and 0 stringify identically, but normalise anyway so callers cannot
  // accidentally depend on the sign of zero.
  return JSON.stringify(value === 0 ? 0 : value);
}

/**
 * Serialises a value to canonical JSON.
 *
 * @param {unknown} value
 * @returns {string}
 * @throws {TypeError} on undefined at the root or any unsupported type
 */
function canonicalize(value) {
  if (value === null) {
    return 'null';
  }

  if (value === undefined) {
    throw new TypeError('Cannot canonicalise undefined');
  }

  const type = typeof value;

  if (type === 'string') {
    return JSON.stringify(normalizeString(value));
  }

  if (type === 'number') {
    return canonicalizeNumber(value);
  }

  if (type === 'boolean') {
    return value ? 'true' : 'false';
  }

  if (value instanceof Date) {
    return JSON.stringify(value.toISOString());
  }

  if (Array.isArray(value)) {
    const items = value.map((item) =>
      item === undefined ? 'null' : canonicalize(item)
    );
    return `[${items.join(',')}]`;
  }

  if (isPlainObject(value)) {
    const keys = Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort();

    const members = keys.map(
      (key) => `${JSON.stringify(normalizeString(key))}:${canonicalize(value[key])}`
    );

    return `{${members.join(',')}}`;
  }

  throw new TypeError(`Cannot canonicalise value of type ${type}`);
}

/**
 * SHA-256 of a canonical JSON document, as lowercase hex.
 *
 * Objects are canonicalised first; strings are hashed as given (useful for
 * hashing file bytes encoded as a string or a pre-serialised document).
 *
 * @param {unknown} input
 * @returns {string} 64-character lowercase hex digest
 */
function sha256Hex(input) {
  const payload = typeof input === 'string' ? input : canonicalize(input);

  return crypto.createHash('sha256').update(payload, 'utf8').digest('hex');
}

module.exports = { canonicalize, sha256Hex };
