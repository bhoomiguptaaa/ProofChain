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

async function createUser({ name, email, role }) {
  return User.create({
    name,
    email,
    passwordHash: await bcrypt.hash(PASSWORD, 4),
    role,
  });
}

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

/** Procurement, an admin, supplier A (the PO owner) and supplier B. */
async function seedActors() {
  const [procurement, admin, supplierA, supplierB] = await Promise.all([
    createUser({ name: 'Pat Procurement', email: 'procurement@example.com', role: 'procurement' }),
    createUser({ name: 'Ada Admin', email: 'admin@example.com', role: 'admin' }),
    createUser({ name: 'Sam Supplier A', email: 'supplier-a@example.com', role: 'supplier' }),
    createUser({ name: 'Sasha Supplier B', email: 'supplier-b@example.com', role: 'supplier' }),
  ]);

  return {
    procurement,
    admin,
    supplierA,
    supplierB,
    procurementClient: await signIn(procurement.email),
    adminClient: await signIn(admin.email),
    supplierAClient: await signIn(supplierA.email),
    supplierBClient: await signIn(supplierB.email),
  };
}

/** A 500-unit PO owned by supplier A, still awaiting a warehouse receipt. */
async function seedPurchaseOrder(actors, poNumber = 'PO-CLAIM-1') {
  const created = await send(actors.procurementClient, 'post', '/api/shipments', {
    poNumber,
    supplierId: String(actors.supplierA._id),
    items: [
      { sku: 'SKU-1', name: 'Steel bracket', unitPriceCents: 1000, orderedQty: 500 },
      { sku: 'SKU-2', name: 'Rubber washer', unitPriceCents: 200, orderedQty: 100 },
    ],
  });

  expect(created.status).toBe(201);

  return created.body.shipment;
}

describe('PATCH /api/shipments/:id/supplier-claim', () => {
  it('lets a supplier declare quantities on its own shipment and chains the claim', async () => {
    const actors = await seedActors();
    const shipment = await seedPurchaseOrder(actors);

    expect(shipment.items[0].supplierDeclaredQty).toBeNull();
    expect(shipment.lastEventSeq).toBe(1);

    const res = await send(
      actors.supplierAClient,
      'patch',
      `/api/shipments/${shipment._id}/supplier-claim`,
      { items: [{ sku: 'SKU-1', supplierDeclaredQty: 470 }] }
    );

    expect(res.status).toBe(200);
    expect(res.body.shipment.items).toEqual([
      expect.objectContaining({ sku: 'SKU-1', supplierDeclaredQty: 470 }),
      expect.objectContaining({ sku: 'SKU-2', supplierDeclaredQty: null }),
    ]);
    expect(res.body.shipment.lastEventSeq).toBe(2);
    expect(res.body.shipment.status).toBe('po_created');
    expect(res.body.shipment.chainHead).toMatch(/^[0-9a-f]{64}$/);
    expect(res.body.shipment.chainHeadSignature).toMatch(/^[0-9a-f]{64}$/);

    const timeline = await actors.supplierAClient.agent.get(
      `/api/shipments/${shipment._id}/timeline`
    );

    expect(timeline.status).toBe(200);
    expect(timeline.body.events.map((event) => event.eventType)).toEqual([
      'PO_CREATED',
      'SUPPLIER_CLAIM_RECORDED',
    ]);
    expect(timeline.body.events[1]).toMatchObject({
      seq: 2,
      actorRole: 'supplier',
      prevHash: timeline.body.events[0].hash,
    });
    expect(timeline.body.events[1].payload).toMatchObject({
      items: [{ sku: 'SKU-1', declaredQty: 470 }],
      totalDeclaredQty: 470,
      supplierId: String(actors.supplierA._id),
    });

    const verify = await actors.supplierAClient.agent.get(
      `/api/shipments/${shipment._id}/verify`
    );

    expect(verify.body).toMatchObject({
      valid: true,
      signatureValid: true,
      totalEvents: 2,
    });
  });

  it('lets an admin record a claim on a shipment it does not own', async () => {
    const actors = await seedActors();
    const shipment = await seedPurchaseOrder(actors);

    const res = await send(
      actors.adminClient,
      'patch',
      `/api/shipments/${shipment._id}/supplier-claim`,
      {
        items: [
          { sku: 'SKU-1', supplierDeclaredQty: 500 },
          { sku: 'SKU-2', supplierDeclaredQty: 98 },
        ],
      }
    );

    expect(res.status).toBe(200);
    expect(res.body.shipment.items[0].supplierDeclaredQty).toBe(500);
    expect(res.body.shipment.items[1].supplierDeclaredQty).toBe(98);

    const stored = await AuditEvent.findOne({ shipment: shipment._id, seq: 2 });
    expect(stored.eventType).toBe('SUPPLIER_CLAIM_RECORDED');
    expect(stored.actorRole).toBe('admin');
    expect(stored.payload.totalDeclaredQty).toBe(598);
  });

  it("answers 404 to another supplier and appends nothing", async () => {
    const actors = await seedActors();
    const shipment = await seedPurchaseOrder(actors);

    const res = await send(
      actors.supplierBClient,
      'patch',
      `/api/shipments/${shipment._id}/supplier-claim`,
      { items: [{ sku: 'SKU-1', supplierDeclaredQty: 10 }] }
    );

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('SHIPMENT_NOT_FOUND');

    // Scoping is checked before anything is written.
    expect(await AuditEvent.countDocuments({ shipment: shipment._id })).toBe(1);

    const stored = await Shipment.findById(shipment._id);
    expect(stored.items[0].supplierDeclaredQty).toBeNull();
  });

  it('rejects unknown SKUs, duplicate lines and negative quantities', async () => {
    const actors = await seedActors();
    const shipment = await seedPurchaseOrder(actors);

    const url = `/api/shipments/${shipment._id}/supplier-claim`;

    const unknown = await send(actors.supplierAClient, 'patch', url, {
      items: [{ sku: 'SKU-NOPE', supplierDeclaredQty: 10 }],
    });
    expect(unknown.status).toBe(400);
    expect(unknown.body.error.code).toBe('UNKNOWN_ITEM');

    const duplicate = await send(actors.supplierAClient, 'patch', url, {
      items: [
        { sku: 'SKU-1', supplierDeclaredQty: 10 },
        { sku: 'SKU-1', supplierDeclaredQty: 12 },
      ],
    });
    expect(duplicate.status).toBe(400);
    expect(duplicate.body.error.code).toBe('DUPLICATE_ITEM');

    const negative = await send(actors.supplierAClient, 'patch', url, {
      items: [{ sku: 'SKU-1', supplierDeclaredQty: -1 }],
    });
    expect(negative.status).toBe(400);
    expect(negative.body.error.code).toBe('VALIDATION_ERROR');

    // Procurement may read every shipment but may not speak for the supplier.
    const wrongRole = await send(actors.procurementClient, 'patch', url, {
      items: [{ sku: 'SKU-1', supplierDeclaredQty: 10 }],
    });
    expect(wrongRole.status).toBe(403);

    expect(await AuditEvent.countDocuments({ shipment: shipment._id })).toBe(1);
  });
});
