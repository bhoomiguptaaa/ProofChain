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
const { connectDb, disconnectDb } = require('../../src/config/db');

jest.setTimeout(120000);

const config = {
  NODE_ENV: 'test',
  PORT: 8000,
  MONGO_URI: 'mongodb://127.0.0.1:27017/proofchain_test',
  JWT_SECRET: 'k'.repeat(40),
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
  ]);

  app = createApp(config);
});

afterAll(async () => {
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
  ]);
});

/** Creates a user directly: rounds are lowered because tests log in constantly. */
async function createUser({ name, email, role }) {
  return User.create({
    name,
    email,
    passwordHash: await bcrypt.hash(PASSWORD, 4),
    role,
  });
}

/** Logs in and returns an agent plus the CSRF token bound to its cookies. */
async function signIn(email) {
  const agent = request.agent(app);

  const res = await agent.post('/api/auth/login').send({ email, password: PASSWORD });
  expect(res.status).toBe(200);

  const csrf = await agent.get('/api/auth/csrf-token');
  expect(csrf.status).toBe(200);

  return { agent, csrfToken: csrf.body.csrfToken };
}

function send(client, method, url, body) {
  const call = client.agent[method](url).set('x-csrf-token', client.csrfToken);

  return body === undefined ? call : call.send(body);
}

const poPayload = (supplierId, overrides = {}) => ({
  poNumber: 'PO-2026-0001',
  supplierId: String(supplierId),
  items: [
    {
      sku: 'SKU-1',
      name: 'Steel bracket',
      unitPriceCents: 1000,
      orderedQty: 500,
    },
  ],
  ...overrides,
});

const receipt = (receivedQty, damagedQty = 0) => ({
  items: [{ sku: 'SKU-1', receivedQty, damagedQty }],
});

/** Standard cast: procurement, warehouse, supplier A and supplier B. */
async function seedActors() {
  const [procurement, warehouse, supplierA, supplierB] = await Promise.all([
    createUser({ name: 'Pat Procurement', email: 'procurement@example.com', role: 'procurement' }),
    createUser({ name: 'Wendy Warehouse', email: 'warehouse@example.com', role: 'warehouse' }),
    createUser({ name: 'Sam Supplier A', email: 'supplier-a@example.com', role: 'supplier' }),
    createUser({ name: 'Sasha Supplier B', email: 'supplier-b@example.com', role: 'supplier' }),
  ]);

  return {
    procurement,
    warehouse,
    supplierA,
    supplierB,
    procurementClient: await signIn(procurement.email),
    warehouseClient: await signIn(warehouse.email),
    supplierAClient: await signIn(supplierA.email),
    supplierBClient: await signIn(supplierB.email),
  };
}

describe('POST /api/shipments', () => {
  it('creates a PO and opens the chain with PO_CREATED', async () => {
    const actors = await seedActors();

    const res = await send(
      actors.procurementClient,
      'post',
      '/api/shipments',
      poPayload(actors.supplierA._id)
    );

    expect(res.status).toBe(201);
    expect(res.body.shipment).toMatchObject({
      poNumber: 'PO-2026-0001',
      status: 'po_created',
      lastEventSeq: 1,
      financialExposureCents: 0,
    });
    expect(res.body.shipment.chainHead).toMatch(/^[0-9a-f]{64}$/);
    expect(res.body.shipment.items[0]).toMatchObject({
      sku: 'SKU-1',
      orderedQty: 500,
      receivedQty: 0,
      missingQty: 0,
    });
  });

  it('rejects a supplierId that is not a supplier', async () => {
    const actors = await seedActors();

    const res = await send(
      actors.procurementClient,
      'post',
      '/api/shipments',
      poPayload(actors.warehouse._id)
    );

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('SUPPLIER_INVALID');
  });

  it('rejects a duplicate PO number', async () => {
    const actors = await seedActors();
    const payload = poPayload(actors.supplierA._id);

    await send(actors.procurementClient, 'post', '/api/shipments', payload).expect(201);
    const res = await send(actors.procurementClient, 'post', '/api/shipments', payload);

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('PO_NUMBER_EXISTS');
  });
});

describe('POST /api/shipments/:id/receive', () => {
  it('reconciles a shortage and auto-opens a dispute', async () => {
    const actors = await seedActors();

    const created = await send(
      actors.procurementClient,
      'post',
      '/api/shipments',
      poPayload(actors.supplierA._id)
    );
    expect(created.status).toBe(201);

    const shipmentId = created.body.shipment._id;

    const res = await send(
      actors.warehouseClient,
      'post',
      `/api/shipments/${shipmentId}/receive`,
      receipt(460, 10)
    );

    expect(res.status).toBe(201);

    const { shipment, dispute } = res.body;

    // 500 ordered, 460 received of which 10 damaged.
    expect(shipment.items[0]).toMatchObject({
      orderedQty: 500,
      receivedQty: 460,
      damagedQty: 10,
      missingQty: 40,
    });
    expect(shipment.status).toBe('disputed');
    // (40 missing + 10 damaged) x 1000 cents.
    expect(shipment.financialExposureCents).toBe(50000);
    expect(shipment.receivedAt).toEqual(expect.any(String));
    expect(String(shipment.receivedBy)).toBe(String(actors.warehouse._id));

    expect(dispute).toMatchObject({
      status: 'open',
      shortageQty: 40,
      damagedQty: 10,
      financialExposureCents: 50000,
      openedBy: null,
    });

    const stored = await Dispute.findOne({ shipment: shipmentId });
    expect(stored).not.toBeNull();
    expect(stored.status).toBe('open');

    const timeline = await actors.warehouseClient.agent.get(
      `/api/shipments/${shipmentId}/timeline`
    );

    expect(timeline.status).toBe(200);
    expect(timeline.body.events.map((event) => event.eventType)).toEqual([
      'PO_CREATED',
      'RECEIPT_RECORDED',
      'DISCREPANCY_DETECTED',
      'DISPUTE_OPENED',
    ]);
    expect(timeline.body.events.map((event) => event.seq)).toEqual([1, 2, 3, 4]);
    expect(timeline.body.events[0].prevHash).toBe('GENESIS');

    for (let index = 1; index < timeline.body.events.length; index += 1) {
      expect(timeline.body.events[index].prevHash).toBe(
        timeline.body.events[index - 1].hash
      );
    }

    const verify = await actors.warehouseClient.agent.get(
      `/api/shipments/${shipmentId}/verify`
    );

    expect(verify.status).toBe(200);
    expect(verify.body).toMatchObject({
      valid: true,
      totalEvents: 4,
      firstBrokenSeq: null,
      reason: null,
    });
    expect(verify.body.headHash).toBe(
      timeline.body.events[timeline.body.events.length - 1].hash
    );
  });

  it('records a clean receipt without creating a dispute', async () => {
    const actors = await seedActors();

    const created = await send(
      actors.procurementClient,
      'post',
      '/api/shipments',
      poPayload(actors.supplierA._id)
    );
    const shipmentId = created.body.shipment._id;

    const res = await send(
      actors.warehouseClient,
      'post',
      `/api/shipments/${shipmentId}/receive`,
      receipt(500, 0)
    );

    expect(res.status).toBe(201);
    expect(res.body.dispute).toBeUndefined();
    expect(res.body.shipment.status).toBe('received');
    expect(res.body.shipment.financialExposureCents).toBe(0);
    expect(res.body.shipment.items[0]).toMatchObject({
      receivedQty: 500,
      damagedQty: 0,
      missingQty: 0,
    });

    expect(await Dispute.countDocuments({})).toBe(0);

    const timeline = await actors.warehouseClient.agent.get(
      `/api/shipments/${shipmentId}/timeline`
    );

    expect(timeline.body.events.map((event) => event.eventType)).toEqual([
      'PO_CREATED',
      'RECEIPT_RECORDED',
    ]);
  });

  it('rejects a second receipt with 409 SHIPMENT_ALREADY_RECEIVED', async () => {
    const actors = await seedActors();

    const created = await send(
      actors.procurementClient,
      'post',
      '/api/shipments',
      poPayload(actors.supplierA._id)
    );
    const shipmentId = created.body.shipment._id;

    await send(
      actors.warehouseClient,
      'post',
      `/api/shipments/${shipmentId}/receive`,
      receipt(500, 0)
    ).expect(201);

    const res = await send(
      actors.warehouseClient,
      'post',
      `/api/shipments/${shipmentId}/receive`,
      receipt(500, 0)
    );

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('SHIPMENT_ALREADY_RECEIVED');

    // The rejected attempt must not have appended anything.
    expect(await AuditEvent.countDocuments({ shipment: shipmentId })).toBe(2);
  });

  it('rejects damagedQty greater than receivedQty', async () => {
    const actors = await seedActors();

    const created = await send(
      actors.procurementClient,
      'post',
      '/api/shipments',
      poPayload(actors.supplierA._id)
    );
    const shipmentId = created.body.shipment._id;

    const res = await send(
      actors.warehouseClient,
      'post',
      `/api/shipments/${shipmentId}/receive`,
      receipt(100, 101)
    );

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.details['items.0.damagedQty']).toMatch(
      /cannot exceed receivedQty/
    );
  });
});

describe('RBAC and supplier scoping', () => {
  it('forbids warehouse from creating a PO and procurement from receiving', async () => {
    const actors = await seedActors();

    const createRes = await send(
      actors.warehouseClient,
      'post',
      '/api/shipments',
      poPayload(actors.supplierA._id)
    );

    expect(createRes.status).toBe(403);
    expect(createRes.body.error.code).toBe('FORBIDDEN');

    const created = await send(
      actors.procurementClient,
      'post',
      '/api/shipments',
      poPayload(actors.supplierA._id)
    );
    const shipmentId = created.body.shipment._id;

    const receiveRes = await send(
      actors.procurementClient,
      'post',
      `/api/shipments/${shipmentId}/receive`,
      receipt(500, 0)
    );

    expect(receiveRes.status).toBe(403);
    expect(receiveRes.body.error.code).toBe('FORBIDDEN');
  });

  it('hides another supplier\'s shipment, timeline and verification', async () => {
    const actors = await seedActors();

    const created = await send(
      actors.procurementClient,
      'post',
      '/api/shipments',
      poPayload(actors.supplierA._id)
    );
    const shipmentId = created.body.shipment._id;

    const own = await actors.supplierAClient.agent.get(`/api/shipments/${shipmentId}`);
    expect(own.status).toBe(200);

    for (const path of ['', '/timeline', '/verify']) {
      const res = await actors.supplierBClient.agent.get(
        `/api/shipments/${shipmentId}${path}`
      );

      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('SHIPMENT_NOT_FOUND');
    }
  });

  it('lists only its own shipments for a supplier', async () => {
    const actors = await seedActors();

    await send(
      actors.procurementClient,
      'post',
      '/api/shipments',
      poPayload(actors.supplierA._id, { poNumber: 'PO-A-1' })
    );

    const listed = await actors.supplierAClient.agent.get('/api/shipments');
    expect(listed.body.shipments).toHaveLength(1);

    const otherList = await actors.supplierBClient.agent.get('/api/shipments');
    expect(otherList.body.shipments).toHaveLength(0);

    const procurementList = await actors.procurementClient.agent.get('/api/shipments');
    expect(procurementList.body.shipments).toHaveLength(1);
  });
});

describe('GET /api/shipments list projection', () => {
  it('returns the populated supplier object and supplierName next to the raw id', async () => {
    const actors = await seedActors();

    await send(
      actors.procurementClient,
      'post',
      '/api/shipments',
      poPayload(actors.supplierA._id, { poNumber: 'PO-LIST-1' })
    ).expect(201);

    const listed = await actors.procurementClient.agent.get('/api/shipments');
    expect(listed.status).toBe(200);
    expect(listed.body.shipments).toHaveLength(1);

    const [shipment] = listed.body.shipments;

    // `supplier` stays the raw id: existing consumers compare it to user._id.
    expect(shipment.supplier).toBe(String(actors.supplierA._id));
    expect(shipment.supplierId).toEqual({
      _id: String(actors.supplierA._id),
      name: 'Sam Supplier A',
      email: 'supplier-a@example.com',
    });
    expect(shipment.supplierName).toBe('Sam Supplier A');
  });
});

describe('GET /api/public/sample-proof', () => {
  it('returns a working token and PO number without a session', async () => {
    const actors = await seedActors();

    const created = await send(
      actors.procurementClient,
      'post',
      '/api/shipments',
      poPayload(actors.supplierA._id, { poNumber: 'PO-2026-1001' })
    );

    const res = await request(app).get('/api/public/sample-proof');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      token: created.body.shipment.publicVerifyToken,
      poNumber: 'PO-2026-1001',
    });

    // Whatever token it hands out must actually verify.
    const verify = await request(app).get(`/api/verify/${res.body.token}`);
    expect(verify.status).toBe(200);
    expect(verify.body.valid).toBe(true);
  });

  it('prefers PO-2026-1003 over PO-2026-1001, then any other shipment', async () => {
    const actors = await seedActors();

    await send(
      actors.procurementClient,
      'post',
      '/api/shipments',
      poPayload(actors.supplierA._id, { poNumber: 'PO-2026-1001' })
    ).expect(201);

    const disputed = await send(
      actors.procurementClient,
      'post',
      '/api/shipments',
      poPayload(actors.supplierA._id, { poNumber: 'PO-2026-1003' })
    ).expect(201);

    const preferred = await request(app).get('/api/public/sample-proof');
    expect(preferred.body).toEqual({
      token: disputed.body.shipment.publicVerifyToken,
      poNumber: 'PO-2026-1003',
    });

    await Shipment.deleteMany({ poNumber: { $in: ['PO-2026-1001', 'PO-2026-1003'] } });

    const fallback = await send(
      actors.procurementClient,
      'post',
      '/api/shipments',
      poPayload(actors.supplierA._id, { poNumber: 'PO-2026-9999' })
    ).expect(201);

    const anyShipment = await request(app).get('/api/public/sample-proof');
    expect(anyShipment.body).toEqual({
      token: fallback.body.shipment.publicVerifyToken,
      poNumber: 'PO-2026-9999',
    });
  });

  it('returns 404 when no shipment has a verification token', async () => {
    const res = await request(app).get('/api/public/sample-proof');

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('SAMPLE_PROOF_NOT_FOUND');
  });
});

describe('GET /api/shipments/:id/verify', () => {
  it('detects a tampered audit event', async () => {
    const actors = await seedActors();

    const created = await send(
      actors.procurementClient,
      'post',
      '/api/shipments',
      poPayload(actors.supplierA._id)
    );
    const shipmentId = created.body.shipment._id;

    await send(
      actors.warehouseClient,
      'post',
      `/api/shipments/${shipmentId}/receive`,
      receipt(460, 10)
    ).expect(201);

    const receiptEvent = await AuditEvent.findOne({ shipment: shipmentId, seq: 2 });

    // Rewrite history directly in the database, bypassing the service.
    await AuditEvent.collection.updateOne(
      { _id: receiptEvent._id },
      { $set: { payload: { totalReceivedQty: 500 } } }
    );

    const res = await actors.warehouseClient.agent.get(
      `/api/shipments/${shipmentId}/verify`
    );

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      valid: false,
      totalEvents: 4,
      firstBrokenSeq: 2,
      reason: 'HASH_MISMATCH',
      // The head hash and its HMAC are untouched by a payload rewrite, so the
      // signature still checks out while the chain itself does not.
      chainHeadSignature: expect.stringMatching(/^[0-9a-f]{64}$/),
      signatureValid: true,
    });
  });
});
