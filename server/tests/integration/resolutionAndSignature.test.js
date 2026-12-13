'use strict';

const mongoose = require('mongoose');
const request = require('supertest');
const bcrypt = require('bcryptjs');
const { MongoMemoryServer } = require('mongodb-memory-server');

const { createApp } = require('../../src/app');
const User = require('../../src/models/User');
const Shipment = require('../../src/models/Shipment');
const Dispute = require('../../src/models/Dispute');
const AuditEvent = require('../../src/models/AuditEvent');
const Evidence = require('../../src/models/Evidence');
const { connectDb, disconnectDb } = require('../../src/config/db');

jest.setTimeout(120000);

const config = {
  NODE_ENV: 'test',
  PORT: 8000,
  MONGO_URI: 'mongodb://127.0.0.1:27017/proofchain_test',
  JWT_SECRET: 'k'.repeat(40),
  HMAC_SECRET: 'h'.repeat(40),
  CLIENT_ORIGIN: 'http://localhost:5173',
  COOKIE_SECURE: false,
};

// Same driver/Jest workaround as db.test.js: the mongodb driver loads `os` via
// a dynamic import() that Jest's CommonJS VM cannot resolve, which makes the
// handshake fail with error 183. This spy only forwards the option.
const realConnect = mongoose.connect.bind(mongoose);

const PASSWORD = 'longpassword1';

let mongo;
let app;

beforeAll(async () => {
  jest.spyOn(mongoose, 'connect').mockImplementation((uri, options) =>
    realConnect(uri, { ...options, runtimeAdapters: { os: require('os') } })
  );

  mongo = await MongoMemoryServer.create();
  await connectDb(mongo.getUri());

  await Promise.all([
    User.init(),
    Shipment.init(),
    Dispute.init(),
    AuditEvent.init(),
    Evidence.init(),
  ]);

  // The demo endpoints are off by default everywhere, including here.
  process.env.ENABLE_TAMPER_DEMO = 'true';

  app = createApp(config);
});

afterAll(async () => {
  delete process.env.ENABLE_TAMPER_DEMO;

  await disconnectDb();
  if (mongo) {
    await mongo.stop();
  }
  jest.restoreAllMocks();
});

beforeEach(async () => {
  await Promise.all([
    User.deleteMany({}),
    Shipment.deleteMany({}),
    Dispute.deleteMany({}),
    AuditEvent.deleteMany({}),
    Evidence.deleteMany({}),
  ]);
});

async function createUser({ name, email, role }) {
  return User.create({
    name,
    email,
    passwordHash: await bcrypt.hash(PASSWORD, 4),
    role,
  });
}

async function signIn(email, target = app) {
  const agent = request.agent(target);

  const res = await agent.post('/api/auth/login').send({ email, password: PASSWORD });
  expect(res.status).toBe(200);

  const csrf = await agent.get('/api/auth/csrf-token');
  return { agent, csrfToken: csrf.body.csrfToken };
}

function send(client, method, url, body) {
  const call = client.agent[method](url).set('x-csrf-token', client.csrfToken);

  return body === undefined ? call : call.send(body);
}

async function seedActors() {
  const [procurement, warehouse, supplierA, supplierB, admin] = await Promise.all([
    createUser({ name: 'Pat Procurement', email: 'procurement@example.com', role: 'procurement' }),
    createUser({ name: 'Wendy Warehouse', email: 'warehouse@example.com', role: 'warehouse' }),
    createUser({ name: 'Sam Supplier A', email: 'supplier-a@example.com', role: 'supplier' }),
    createUser({ name: 'Sasha Supplier B', email: 'supplier-b@example.com', role: 'supplier' }),
    createUser({ name: 'Ada Admin', email: 'admin@example.com', role: 'admin' }),
  ]);

  return {
    procurement,
    warehouse,
    supplierA,
    supplierB,
    admin,
    procurementClient: await signIn(procurement.email),
    warehouseClient: await signIn(warehouse.email),
    supplierAClient: await signIn(supplierA.email),
    supplierBClient: await signIn(supplierB.email),
    adminClient: await signIn(admin.email),
  };
}

/** Creates a PO for 500 units and records 460 received / 10 damaged. */
async function seedDisputedShipment(actors, poNumber = 'PO-SIG-1') {
  const created = await send(actors.procurementClient, 'post', '/api/shipments', {
    poNumber,
    supplierId: String(actors.supplierA._id),
    items: [
      { sku: 'SKU-1', name: 'Steel bracket', unitPriceCents: 1000, orderedQty: 500 },
    ],
  });

  expect(created.status).toBe(201);

  const shipmentId = created.body.shipment._id;

  const received = await send(
    actors.warehouseClient,
    'post',
    `/api/shipments/${shipmentId}/receive`,
    { items: [{ sku: 'SKU-1', receivedQty: 460, damagedQty: 10 }] }
  );

  expect(received.status).toBe(201);
  expect(received.body.dispute).toBeTruthy();

  return {
    shipmentId,
    shipment: received.body.shipment,
    dispute: received.body.dispute,
  };
}

async function timeline(client, shipmentId) {
  const res = await client.agent.get(`/api/shipments/${shipmentId}/timeline`);
  expect(res.status).toBe(200);

  return res.body.events;
}

describe('dispute resolution outcome', () => {
  it('persists outcome, amount and timestamp, and chains them on RESOLVED', async () => {
    const actors = await seedActors();
    const { shipmentId, dispute } = await seedDisputedShipment(actors);

    const res = await send(
      actors.procurementClient,
      'patch',
      `/api/disputes/${dispute._id}/status`,
      {
        status: 'resolved',
        resolutionOutcome: 'credit_note',
        resolutionAmount: 400,
        note: 'Credit note issued for the shortage.',
      }
    );

    expect(res.status).toBe(200);
    expect(res.body.dispute).toMatchObject({
      status: 'resolved',
      resolutionOutcome: 'credit_note',
      resolutionAmount: 400,
    });
    expect(Number.isNaN(Date.parse(res.body.dispute.resolvedAt))).toBe(false);

    // Stored, not just echoed back.
    const stored = await Dispute.findById(dispute._id);
    expect(stored.resolutionOutcome).toBe('credit_note');
    expect(stored.resolutionAmount).toBe(400);
    expect(stored.resolvedAt instanceof Date).toBe(true);

    const events = await timeline(actors.warehouseClient, shipmentId);
    const resolvedEvent = events[events.length - 1];

    expect(resolvedEvent.eventType).toBe('RESOLVED');
    expect(resolvedEvent.payload).toMatchObject({
      status: 'resolved',
      resolutionOutcome: 'credit_note',
      resolutionAmount: 400,
      note: 'Credit note issued for the shortage.',
    });

    // The signed head moves with the chain and still verifies.
    const verify = await actors.procurementClient.agent.get(
      `/api/shipments/${shipmentId}/verify`
    );
    expect(verify.body).toMatchObject({
      valid: true,
      totalEvents: events.length,
      signatureValid: true,
    });

    // The PDF report is still generated for a resolved shipment.
    const report = await actors.procurementClient.agent
      .get(`/api/shipments/${shipmentId}/report.pdf`)
      .buffer(true);

    expect(report.status).toBe(200);
    expect(report.headers['content-type']).toMatch(/^application\/pdf/);
  });

  it('requires both an outcome and an amount when resolving', async () => {
    const actors = await seedActors();
    const { dispute } = await seedDisputedShipment(actors);

    const missingBoth = await send(
      actors.procurementClient,
      'patch',
      `/api/disputes/${dispute._id}/status`,
      { status: 'resolved' }
    );

    expect(missingBoth.status).toBe(400);
    expect(missingBoth.body.error.code).toBe('VALIDATION_ERROR');
    expect(missingBoth.body.error.details).toMatchObject({
      resolutionOutcome: 'resolutionOutcome is required when resolving a dispute',
      resolutionAmount: 'resolutionAmount is required when resolving a dispute',
    });

    // The dispute is untouched: nothing was resolved.
    const stored = await Dispute.findById(dispute._id);
    expect(stored.status).toBe('open');
    expect(stored.resolutionOutcome).toBeNull();
    expect(stored.resolutionAmount).toBeNull();
  });

  it('rejects an unknown outcome and a negative amount', async () => {
    const actors = await seedActors();
    const { dispute } = await seedDisputedShipment(actors);

    for (const body of [
      { status: 'resolved', resolutionOutcome: 'store_credit', resolutionAmount: 10 },
      { status: 'resolved', resolutionOutcome: 'settled', resolutionAmount: 10 },
      { status: 'resolved', resolutionOutcome: 'write_off', resolutionAmount: -1 },
      { status: 'resolved', resolutionOutcome: 'write_off' },
    ]) {
      const res = await send(
        actors.procurementClient,
        'patch',
        `/api/disputes/${dispute._id}/status`,
        body
      );

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }

    const stored = await Dispute.findById(dispute._id);
    expect(stored.status).toBe('open');
  });

  it('accepts the deprecated resolvedAmountCents alias and converts it', async () => {
    const actors = await seedActors();
    const { dispute } = await seedDisputedShipment(actors);

    const res = await send(
      actors.procurementClient,
      'patch',
      `/api/disputes/${dispute._id}/status`,
      { status: 'resolved', resolutionOutcome: 'replacement', resolvedAmountCents: 12550 }
    );

    expect(res.status).toBe(200);
    expect(res.body.dispute.resolutionAmount).toBe(125.5);
    // The integer-cents shape the UI reads is derived, never stored separately.
    expect(res.body.dispute.resolvedAmountCents).toBe(12550);
  });
});

describe('signed chain head', () => {
  it('signs on creation, re-signs on receipt, and reports a valid signature', async () => {
    const actors = await seedActors();

    const created = await send(actors.procurementClient, 'post', '/api/shipments', {
      poNumber: 'PO-SIG-HEAD',
      supplierId: String(actors.supplierA._id),
      items: [
        { sku: 'SKU-1', name: 'Steel bracket', unitPriceCents: 1000, orderedQty: 10 },
      ],
    });

    expect(created.status).toBe(201);

    const shipmentId = created.body.shipment._id;
    const createdSignature = created.body.shipment.chainHeadSignature;

    expect(createdSignature).toMatch(/^[0-9a-f]{64}$/);

    const afterCreate = await actors.procurementClient.agent.get(
      `/api/shipments/${shipmentId}/verify`
    );

    expect(afterCreate.body).toMatchObject({
      valid: true,
      totalEvents: 1,
      chainHeadSignature: createdSignature,
      signatureValid: true,
    });

    await send(actors.warehouseClient, 'post', `/api/shipments/${shipmentId}/receive`, {
      items: [{ sku: 'SKU-1', receivedQty: 10, damagedQty: 0 }],
    }).expect(201);

    const afterReceipt = await actors.procurementClient.agent.get(
      `/api/shipments/${shipmentId}/verify`
    );

    expect(afterReceipt.body).toMatchObject({
      valid: true,
      totalEvents: 2,
      signatureValid: true,
    });
    expect(afterReceipt.body.chainHeadSignature).toMatch(/^[0-9a-f]{64}$/);
    expect(afterReceipt.body.chainHeadSignature).not.toBe(createdSignature);
    expect(afterReceipt.body.chainHeadSignature).toBe(
      (await Shipment.findById(shipmentId)).chainHeadSignature
    );
  });

  it('exposes the signature on the public verifier', async () => {
    const actors = await seedActors();
    const { shipmentId, shipment } = await seedDisputedShipment(actors);

    const res = await request(app).get(`/api/verify/${shipment.publicVerifyToken}`);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ valid: true, signatureValid: true });
    expect(res.body.chainHeadSignature).toMatch(/^[0-9a-f]{64}$/);

    const stored = await Shipment.findById(shipmentId);
    expect(res.body.chainHeadSignature).toBe(stored.chainHeadSignature);
  });

  it('flags signatureValid: false when the stored signature is altered', async () => {
    const actors = await seedActors();
    const { shipmentId, shipment } = await seedDisputedShipment(actors);

    await Shipment.collection.updateOne(
      { _id: new mongoose.Types.ObjectId(shipmentId) },
      { $set: { chainHeadSignature: 'ab'.repeat(32) } }
    );

    const verify = await actors.procurementClient.agent.get(
      `/api/shipments/${shipmentId}/verify`
    );

    // The chain itself is untouched, so only the signature check fails.
    expect(verify.body).toMatchObject({
      valid: true,
      signatureValid: false,
      chainHeadSignature: 'ab'.repeat(32),
    });

    const publicRes = await request(app).get(`/api/verify/${shipment.publicVerifyToken}`);
    expect(publicRes.body).toMatchObject({ valid: true, signatureValid: false });
  });
});

describe('GET /api/shipments/:id/receipt', () => {
  it('returns a downloadable signed JSON receipt', async () => {
    const actors = await seedActors();
    const { shipmentId, shipment } = await seedDisputedShipment(actors, 'PO-SIG-2');

    const res = await actors.supplierAClient.agent.get(
      `/api/shipments/${shipmentId}/receipt`
    );

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^application\/json/);
    expect(res.headers['content-disposition']).toBe(
      'attachment; filename="proofchain-PO-SIG-2-receipt.json"'
    );
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['cache-control']).toBe('no-store');

    expect(res.body).toMatchObject({
      poNumber: 'PO-SIG-2',
      shipmentId,
      supplier: String(actors.supplierA._id),
      supplierName: 'Sam Supplier A',
      status: 'disputed',
      signatureAlgorithm: 'HMAC-SHA256',
      chainValid: true,
      signatureValid: true,
    });
    expect(res.body.lastEventSeq).toBe(4);
    expect(res.body.chainHead).toBe(shipment.chainHead);
    expect(res.body.chainHeadSignature).toBe(shipment.chainHeadSignature);
    expect(Number.isNaN(Date.parse(res.body.generatedAt))).toBe(false);

    // No pricing, evidence or comment detail leaks into the receipt.
    const serialised = JSON.stringify(res.body);
    expect(serialised).not.toMatch(/unitPriceCents|comments|items|evidence/);
  });

  it('hides another supplier\'s shipment', async () => {
    const actors = await seedActors();
    const { shipmentId } = await seedDisputedShipment(actors);

    const res = await actors.supplierBClient.agent.get(
      `/api/shipments/${shipmentId}/receipt`
    );

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('SHIPMENT_NOT_FOUND');
  });

  it('requires authentication', async () => {
    const actors = await seedActors();
    const { shipmentId } = await seedDisputedShipment(actors);

    const res = await request(app).get(`/api/shipments/${shipmentId}/receipt`);

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });
});

describe('demo tamper and restore', () => {
  it('breaks the chain, reports HASH_MISMATCH, then restores it', async () => {
    const actors = await seedActors();
    const { shipmentId } = await seedDisputedShipment(actors);

    const tampered = await send(
      actors.adminClient,
      'post',
      `/api/shipments/${shipmentId}/tamper`
    );

    expect(tampered.status).toBe(200);
    expect(tampered.body).toMatchObject({
      seq: 4,
      alreadyTampered: false,
      verification: {
        valid: false,
        firstBrokenSeq: 4,
        reason: 'HASH_MISMATCH',
      },
    });

    const verify = await actors.warehouseClient.agent.get(
      `/api/shipments/${shipmentId}/verify`
    );

    expect(verify.body).toMatchObject({
      valid: false,
      firstBrokenSeq: 4,
      reason: 'HASH_MISMATCH',
    });
    // The head digest and its signature are unchanged; only the payload moved.
    expect(verify.body.signatureValid).toBe(true);

    const restored = await send(
      actors.adminClient,
      'post',
      `/api/shipments/${shipmentId}/restore`
    );

    expect(restored.status).toBe(200);
    expect(restored.body).toMatchObject({
      seq: 4,
      verification: { valid: true, firstBrokenSeq: null, reason: null },
    });

    const verifyAgain = await actors.warehouseClient.agent.get(
      `/api/shipments/${shipmentId}/verify`
    );

    expect(verifyAgain.body).toMatchObject({
      valid: true,
      totalEvents: 4,
      signatureValid: true,
    });
  });

  it('tampers a specific sequence on request', async () => {
    const actors = await seedActors();
    const { shipmentId } = await seedDisputedShipment(actors);

    const res = await send(
      actors.adminClient,
      'post',
      `/api/shipments/${shipmentId}/tamper`,
      { seq: 2 }
    );

    expect(res.status).toBe(200);
    expect(res.body.seq).toBe(2);
    expect(res.body.verification).toMatchObject({
      valid: false,
      firstBrokenSeq: 2,
      reason: 'HASH_MISMATCH',
    });

    // Restoring the only tampered event repairs the chain.
    await send(
      actors.adminClient,
      'post',
      `/api/shipments/${shipmentId}/restore`
    ).expect(200);

    const verify = await actors.procurementClient.agent.get(
      `/api/shipments/${shipmentId}/verify`
    );
    expect(verify.body.valid).toBe(true);
  });

  it('is refused to every non-admin role and to anonymous callers', async () => {
    const actors = await seedActors();
    const { shipmentId } = await seedDisputedShipment(actors);

    for (const client of [
      actors.procurementClient,
      actors.warehouseClient,
      actors.supplierAClient,
    ]) {
      for (const action of ['tamper', 'restore']) {
        const res = await send(client, 'post', `/api/shipments/${shipmentId}/${action}`);

        expect(res.status).toBe(403);
        expect(res.body.error.code).toBe('FORBIDDEN');
      }
    }

    for (const action of ['tamper', 'restore']) {
      const anonymous = await request(app).post(`/api/shipments/${shipmentId}/${action}`);

      expect(anonymous.status).toBe(401);
      expect(anonymous.body.error.code).toBe('UNAUTHORIZED');
    }
  });

  it('returns DEMO_DISABLED unless ENABLE_TAMPER_DEMO is exactly "true"', async () => {
    const actors = await seedActors();
    const { shipmentId } = await seedDisputedShipment(actors);

    delete process.env.ENABLE_TAMPER_DEMO;

    try {
      const disabled = await send(
        actors.adminClient,
        'post',
        `/api/shipments/${shipmentId}/tamper`
      );

      expect(disabled.status).toBe(403);
      expect(disabled.body.error.code).toBe('DEMO_DISABLED');

      // Non-production no longer implies enabled: production is not special.
      const productionApp = createApp({ ...config, NODE_ENV: 'production' });
      const productionAdmin = await signIn(actors.admin.email, productionApp);

      const productionDisabled = await send(
        productionAdmin,
        'post',
        `/api/shipments/${shipmentId}/tamper`
      );

      expect(productionDisabled.status).toBe(403);
      expect(productionDisabled.body.error.code).toBe('DEMO_DISABLED');

      process.env.ENABLE_TAMPER_DEMO = 'true';

      const enabled = await send(
        productionAdmin,
        'post',
        `/api/shipments/${shipmentId}/tamper`
      );

      expect(enabled.status).toBe(200);
      expect(enabled.body.verification.valid).toBe(false);
    } finally {
      process.env.ENABLE_TAMPER_DEMO = 'true';
    }
  });

  it('reports NOT_TAMPERED when there is nothing to restore', async () => {
    const actors = await seedActors();
    const { shipmentId } = await seedDisputedShipment(actors);

    const res = await send(
      actors.adminClient,
      'post',
      `/api/shipments/${shipmentId}/restore`
    );

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('NOT_TAMPERED');
  });

  it('keeps the legacy /demo-tamper and /demo-restore aliases working', async () => {
    const actors = await seedActors();
    const { shipmentId } = await seedDisputedShipment(actors);

    const tampered = await send(
      actors.adminClient,
      'post',
      `/api/shipments/${shipmentId}/demo-tamper`
    );
    expect(tampered.status).toBe(200);

    const restored = await send(
      actors.adminClient,
      'post',
      `/api/shipments/${shipmentId}/demo-restore`
    );
    expect(restored.status).toBe(200);
    expect(restored.body.verification.valid).toBe(true);
  });
});

