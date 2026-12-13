'use strict';

const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

const AuditEvent = require('../../src/models/AuditEvent');
const {
  appendEvent,
  computeEventHash,
  verifyChain,
} = require('../../src/services/auditChain.service');
const { canonicalize, sha256Hex } = require('../../src/utils/canonicalJson');
const { connectDb, disconnectDb } = require('../../src/config/db');

jest.setTimeout(120000);

// Same driver/Jest workaround as db.test.js and auth.test.js: the mongodb
// driver loads `os` via a dynamic import() that Jest's CommonJS VM cannot
// resolve, which makes the handshake fail with error 183. This spy only
// forwards the option and still calls the real connect.
const realConnect = mongoose.connect.bind(mongoose);

let mongo;

beforeAll(async () => {
  jest.spyOn(mongoose, 'connect').mockImplementation((uri, options) =>
    realConnect(uri, { ...options, runtimeAdapters: { os: require('os') } })
  );

  mongo = await MongoMemoryServer.create();
  await connectDb(mongo.getUri());
  await AuditEvent.init();
});

afterAll(async () => {
  await disconnectDb();
  if (mongo) {
    await mongo.stop();
  }
  jest.restoreAllMocks();
});

beforeEach(async () => {
  await AuditEvent.deleteMany({});
});

function newShipmentId() {
  return new mongoose.Types.ObjectId();
}

/** Appends a three-event chain and returns the created documents. */
async function seedChain(shipmentId) {
  const actorId = new mongoose.Types.ObjectId();

  return [
    await appendEvent({
      shipmentId,
      eventType: 'SHIPMENT_CREATED',
      actorId,
      actorRole: 'procurement',
      payload: { poNumber: 'PO-1001', orderedQty: 10 },
    }),
    await appendEvent({
      shipmentId,
      eventType: 'SHIPMENT_DISPATCHED',
      actorId,
      actorRole: 'supplier',
      payload: { carrier: 'Example Freight' },
    }),
    await appendEvent({
      shipmentId,
      eventType: 'SHIPMENT_DELIVERED',
      actorId,
      actorRole: 'supplier',
      payload: { deliveredAt: '2026-12-13T09:41:07.512Z' },
    }),
  ];
}

describe('canonicalJson', () => {
  it('serialises keys in a stable order regardless of insertion order', () => {
    const first = { z: 1, a: { y: 2, b: [3, { d: 4, c: 5 }] } };
    const second = { a: { b: [3, { c: 5, d: 4 }], y: 2 }, z: 1 };

    expect(canonicalize(first)).toBe('{"a":{"b":[3,{"c":5,"d":4}],"y":2},"z":1}');
    expect(canonicalize(first)).toBe(canonicalize(second));
    expect(sha256Hex(first)).toBe(sha256Hex(second));
  });

  it('produces a 64-character lowercase hex digest', () => {
    expect(sha256Hex({ a: 1 })).toMatch(/^[0-9a-f]{64}$/);
  });

  it('omits undefined members but keeps null', () => {
    expect(canonicalize({ a: undefined, b: null, c: 0 })).toBe('{"b":null,"c":0}');
  });

  it('normalises strings to NFC', () => {
    const decomposed = { note: 'e\u0301' };
    const composed = { note: '\u00e9' };

    expect(canonicalize(decomposed)).toBe(canonicalize(composed));
    expect(sha256Hex(decomposed)).toBe(sha256Hex(composed));
  });

  it('preserves array order', () => {
    expect(sha256Hex([1, 2, 3])).not.toBe(sha256Hex([3, 2, 1]));
  });

  it('matches a known SHA-256 vector for raw strings', () => {
    expect(sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    );
  });
});

describe('appendEvent', () => {
  it('numbers a new chain from 1 and links each event to the previous hash', async () => {
    const shipmentId = newShipmentId();
    const events = await seedChain(shipmentId);

    expect(events.map((event) => event.seq)).toEqual([1, 2, 3]);
    expect(events[0].prevHash).toBe('GENESIS');
    expect(events[1].prevHash).toBe(events[0].hash);
    expect(events[2].prevHash).toBe(events[1].hash);

    for (const event of events) {
      expect(event.hash).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it('stores fields from which the digest can be recomputed', async () => {
    const shipmentId = newShipmentId();
    const events = await seedChain(shipmentId);

    expect(computeEventHash(events[1].toObject())).toBe(events[1].hash);
  });

  it('rejects an unknown event type', async () => {
    await expect(
      appendEvent({
        shipmentId: newShipmentId(),
        eventType: 'NOT_AN_EVENT',
        payload: {},
      })
    ).rejects.toThrow(/Unsupported eventType/);
  });
});

describe('verifyChain', () => {
  it('reports an intact chain as valid', async () => {
    const shipmentId = newShipmentId();
    const events = await seedChain(shipmentId);

    const result = await verifyChain(shipmentId);

    expect(result).toEqual({
      valid: true,
      totalEvents: 3,
      firstBrokenSeq: null,
      reason: null,
      headHash: events[2].hash,
    });
  });

  it('reports NO_EVENTS for a shipment with no events', async () => {
    const result = await verifyChain(newShipmentId());

    expect(result).toEqual({
      valid: false,
      totalEvents: 0,
      firstBrokenSeq: null,
      reason: 'NO_EVENTS',
    });
  });

  it('detects a tampered payload as HASH_MISMATCH at that sequence', async () => {
    const shipmentId = newShipmentId();
    const events = await seedChain(shipmentId);

    await AuditEvent.collection.updateOne(
      { _id: events[1]._id },
      { $set: { payload: { carrier: 'Tampered Freight' } } }
    );

    const result = await verifyChain(shipmentId);

    expect(result).toEqual({
      valid: false,
      totalEvents: 3,
      firstBrokenSeq: 2,
      reason: 'HASH_MISMATCH',
    });
  });

  it('detects a tampered hash as HASH_MISMATCH at that sequence', async () => {
    const shipmentId = newShipmentId();
    const events = await seedChain(shipmentId);

    await AuditEvent.collection.updateOne(
      { _id: events[1]._id },
      { $set: { hash: 'f'.repeat(64) } }
    );

    const result = await verifyChain(shipmentId);

    expect(result).toEqual({
      valid: false,
      totalEvents: 3,
      firstBrokenSeq: 2,
      reason: 'HASH_MISMATCH',
    });
  });

  it('detects a deleted event as SEQ_GAP at the missing sequence', async () => {
    const shipmentId = newShipmentId();
    const events = await seedChain(shipmentId);

    await AuditEvent.collection.deleteOne({ _id: events[1]._id });

    const result = await verifyChain(shipmentId);

    expect(result).toEqual({
      valid: false,
      totalEvents: 2,
      firstBrokenSeq: 2,
      reason: 'SEQ_GAP',
    });
  });

  it('detects a broken prevHash link as PREV_HASH_MISMATCH', async () => {
    const shipmentId = newShipmentId();
    const events = await seedChain(shipmentId);

    // Re-point event 3 at a different predecessor without touching its own
    // digest, which is exactly what a reordering attack looks like.
    await AuditEvent.collection.updateOne(
      { _id: events[2]._id },
      { $set: { prevHash: events[0].hash } }
    );

    const result = await verifyChain(shipmentId);

    expect(result.firstBrokenSeq).toBe(3);
    expect(result.reason).toBe('PREV_HASH_MISMATCH');
    expect(result.valid).toBe(false);
  });
});
