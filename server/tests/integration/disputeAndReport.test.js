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

async function signIn(email) {
  const agent = request.agent(app);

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

/** Flagship shipment: 500 ordered, 460 received of which 10 damaged. */
async function seedDisputedShipment(actors, poNumber = 'PO-D-1') {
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

describe('dispute lifecycle', () => {
  it('moves open -> supplier_responded -> under_review -> resolved, chaining every step', async () => {
    const actors = await seedActors();
    const { shipmentId, dispute } = await seedDisputedShipment(actors);

    // Supplier sees only its own disputes, with the shipment populated.
    const own = await actors.supplierAClient.agent.get('/api/disputes');
    expect(own.status).toBe(200);
    expect(own.body.disputes).toHaveLength(1);
    expect(own.body.disputes[0].shipment.poNumber).toBe('PO-D-1');
    expect(own.body.disputes[0].status).toBe('open');

    const other = await actors.supplierBClient.agent.get('/api/disputes');
    expect(other.body.disputes).toHaveLength(0);

    // Supplier reply auto-advances the status and is chained.
    const comment = await send(
      actors.supplierAClient,
      'post',
      `/api/disputes/${dispute._id}/comments`,
      { message: 'We shipped 470 units; two cartons were crushed in transit.' }
    );

    expect(comment.status).toBe(201);
    expect(comment.body.dispute.status).toBe('supplier_responded');
    expect(comment.body.dispute.comments).toHaveLength(1);
    expect(comment.body.dispute.comments[0]).toMatchObject({
      authorRole: 'supplier',
      message: 'We shipped 470 units; two cartons were crushed in transit.',
    });

    let events = await timeline(actors.supplierAClient, shipmentId);
    expect(events).toHaveLength(5);
    expect(events[4].eventType).toBe('DISPUTE_COMMENT');
    expect(events[4].actorRole).toBe('supplier');

    let verify = await actors.supplierAClient.agent.get(
      `/api/shipments/${shipmentId}/verify`
    );
    expect(verify.body).toMatchObject({ valid: true, totalEvents: 5 });

    // Procurement triages.
    const review = await send(
      actors.procurementClient,
      'patch',
      `/api/disputes/${dispute._id}/status`,
      { status: 'under_review', note: 'Checking the carrier claim.' }
    );

    expect(review.status).toBe(200);
    expect(review.body.dispute.status).toBe('under_review');

    events = await timeline(actors.procurementClient, shipmentId);
    expect(events[5].eventType).toBe('STATUS_CHANGED');
    expect(events[5].payload).toMatchObject({
      previousStatus: 'supplier_responded',
      status: 'under_review',
      note: 'Checking the carrier claim.',
    });

    // Procurement resolves: dispute and shipment both close, chain stays valid.
    const resolved = await send(
      actors.procurementClient,
      'patch',
      `/api/disputes/${dispute._id}/status`,
      {
        status: 'resolved',
        note: 'Credit issued to procurement.',
        resolutionOutcome: 'credit_note',
        resolutionAmount: 500,
      }
    );

    expect(resolved.status).toBe(200);
    expect(resolved.body.dispute.status).toBe('resolved');
    expect(resolved.body.dispute).toMatchObject({
      resolutionOutcome: 'credit_note',
      resolutionAmount: 500,
    });

    const shipmentAfter = await actors.procurementClient.agent.get(
      `/api/shipments/${shipmentId}`
    );
    expect(shipmentAfter.body.shipment.status).toBe('resolved');

    events = await timeline(actors.procurementClient, shipmentId);
    expect(events).toHaveLength(7);
    expect(events[6].eventType).toBe('RESOLVED');

    verify = await actors.warehouseClient.agent.get(
      `/api/shipments/${shipmentId}/verify`
    );
    expect(verify.body).toMatchObject({
      valid: true,
      totalEvents: 7,
      firstBrokenSeq: null,
      reason: null,
    });

    // A resolved dispute is terminal for comments.
    const late = await send(
      actors.supplierAClient,
      'post',
      `/api/disputes/${dispute._id}/comments`,
      { message: 'One more note after resolution.' }
    );

    expect(late.status).toBe(409);
    expect(late.body.error.code).toBe('DISPUTE_CLOSED');
  });

  it('filters disputes by status', async () => {
    const actors = await seedActors();
    const { dispute } = await seedDisputedShipment(actors);

    await send(actors.procurementClient, 'patch', `/api/disputes/${dispute._id}/status`, {
      status: 'resolved',
      resolutionOutcome: 'write_off',
      resolutionAmount: 0,
    }).expect(200);

    const open = await actors.procurementClient.agent.get('/api/disputes?status=open');
    expect(open.body.disputes).toHaveLength(0);

    const resolved = await actors.procurementClient.agent.get(
      '/api/disputes?status=resolved'
    );
    expect(resolved.body.disputes).toHaveLength(1);

    const invalid = await actors.procurementClient.agent.get('/api/disputes?status=nope');
    expect(invalid.status).toBe(400);
    expect(invalid.body.error.code).toBe('INVALID_STATUS');
  });

  it('rejects a no-op status change', async () => {
    const actors = await seedActors();
    const { dispute } = await seedDisputedShipment(actors);

    const res = await send(
      actors.procurementClient,
      'patch',
      `/api/disputes/${dispute._id}/status`,
      { status: 'open' }
    );

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('INVALID_STATUS_TRANSITION');
  });
});

describe('dispute RBAC and scoping', () => {
  it('forbids supplier and warehouse from changing status', async () => {
    const actors = await seedActors();
    const { dispute } = await seedDisputedShipment(actors);

    for (const client of [actors.supplierAClient, actors.warehouseClient]) {
      const res = await send(client, 'patch', `/api/disputes/${dispute._id}/status`, {
        status: 'under_review',
      });

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    }
  });

  it('hides another supplier\'s dispute, comments, and report', async () => {
    const actors = await seedActors();
    const { shipmentId, dispute } = await seedDisputedShipment(actors);

    const detail = await actors.supplierBClient.agent.get(`/api/disputes/${dispute._id}`);
    expect(detail.status).toBe(404);
    expect(detail.body.error.code).toBe('DISPUTE_NOT_FOUND');

    const comment = await send(
      actors.supplierBClient,
      'post',
      `/api/disputes/${dispute._id}/comments`,
      { message: 'Not my shipment.' }
    );
    expect(comment.status).toBe(404);
    expect(comment.body.error.code).toBe('DISPUTE_NOT_FOUND');

    const report = await actors.supplierBClient.agent.get(
      `/api/shipments/${shipmentId}/report.pdf`
    );
    expect(report.status).toBe(404);
    expect(report.body.error.code).toBe('SHIPMENT_NOT_FOUND');
  });
});

describe('GET /api/shipments/:id/report.pdf', () => {
  it('returns a non-empty PDF with attachment headers', async () => {
    const actors = await seedActors();
    const { shipmentId } = await seedDisputedShipment(actors);

    const res = await actors.warehouseClient.agent
      .get(`/api/shipments/${shipmentId}/report.pdf`)
      .buffer(true);

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^application\/pdf/);
    expect(res.headers['content-disposition']).toBe(
      'attachment; filename="proofchain-PO-D-1-report.pdf"'
    );
    expect(Buffer.isBuffer(res.body)).toBe(true);
    expect(res.body.length).toBeGreaterThan(1000);
    // %PDF-
    expect(res.body.subarray(0, 5).toString('latin1')).toBe('%PDF-');
  });

  it('lets the owning supplier download the same report', async () => {
    const actors = await seedActors();
    const { shipmentId } = await seedDisputedShipment(actors);

    const res = await actors.supplierAClient.agent
      .get(`/api/shipments/${shipmentId}/report.pdf`)
      .buffer(true);

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^application\/pdf/);
  });
});
