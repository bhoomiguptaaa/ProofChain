'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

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

// Minimal payloads: only the magic bytes matter to the server, and the same
// bytes must survive the download round-trip unchanged.
const PNG_BYTES = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('proofchain-png-body'),
]);
const PDF_BYTES = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n');

let mongo;
let app;
let uploadDir;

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

  uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'proofchain-uploads-'));
  process.env.UPLOAD_DIR = uploadDir;

  app = createApp(config);
});

afterAll(async () => {
  delete process.env.UPLOAD_DIR;

  if (uploadDir) {
    fs.rmSync(uploadDir, { recursive: true, force: true });
  }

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

/** Creates a PO for 500 units and records a clean 500-unit receipt. */
async function seedReceivedShipment(actors, poNumber = 'PO-EV-1') {
  const created = await send(actors.procurementClient, 'post', '/api/shipments', {
    poNumber,
    supplierId: String(actors.supplierA._id),
    items: [
      { sku: 'SKU-1', name: 'Steel bracket', unitPriceCents: 1000, orderedQty: 500 },
    ],
  });

  expect(created.status).toBe(201);

  const shipmentId = created.body.shipment._id;

  await send(actors.warehouseClient, 'post', `/api/shipments/${shipmentId}/receive`, {
    items: [{ sku: 'SKU-1', receivedQty: 500, damagedQty: 0 }],
  }).expect(201);

  return { shipmentId, shipment: created.body.shipment };
}

function uploadEvidence(client, shipmentId, buffer, { filename, contentType, caption }) {
  const req = client.agent
    .post(`/api/shipments/${shipmentId}/evidence`)
    .set('x-csrf-token', client.csrfToken)
    .attach('file', buffer, { filename, contentType });

  return caption ? req.field('caption', caption) : req;
}

describe('POST /api/shipments/:id/evidence', () => {
  it('stores a PNG, hashes its bytes, and appends EVIDENCE_UPLOADED', async () => {
    const actors = await seedActors();
    const { shipmentId } = await seedReceivedShipment(actors);

    const res = await uploadEvidence(actors.supplierAClient, shipmentId, PNG_BYTES, {
      filename: 'pickup.png',
      contentType: 'image/png',
      caption: 'Pickup photo',
    });

    expect(res.status).toBe(201);

    const sha256 = crypto.createHash('sha256').update(PNG_BYTES).digest('hex');

    expect(res.body.evidence).toMatchObject({
      originalName: 'pickup.png',
      mimeType: 'image/png',
      sizeBytes: PNG_BYTES.length,
      sha256,
      caption: 'Pickup photo',
    });
    expect(res.body.evidence.auditEvent).toBeTruthy();
    // Internal storage details must never be serialised.
    expect(res.body.evidence.data).toBeUndefined();
    expect(res.body.evidence.storagePath).toBeUndefined();

    const storedEvidence = await Evidence.findById(res.body.evidence._id).select('+data');
    expect(Buffer.compare(storedEvidence.data, PNG_BYTES)).toBe(0);

    const timeline = await actors.supplierAClient.agent.get(
      `/api/shipments/${shipmentId}/timeline`
    );

    const eventTypes = timeline.body.events.map((event) => event.eventType);
    expect(eventTypes).toEqual([
      'PO_CREATED',
      'RECEIPT_RECORDED',
      'EVIDENCE_UPLOADED',
    ]);

    const uploadEvent = timeline.body.events[2];
    expect(uploadEvent.fileHash).toBe(sha256);
    expect(uploadEvent.payload).toMatchObject({
      evidenceId: res.body.evidence._id,
      fileName: 'pickup.png',
      mimeType: 'image/png',
      sizeBytes: PNG_BYTES.length,
      sha256,
    });

    const verify = await actors.supplierAClient.agent.get(
      `/api/shipments/${shipmentId}/verify`
    );

    expect(verify.body).toMatchObject({
      valid: true,
      totalEvents: 3,
      firstBrokenSeq: null,
      reason: null,
    });
  });

  it('downloads the exact stored bytes', async () => {
    const actors = await seedActors();
    const { shipmentId } = await seedReceivedShipment(actors);

    const uploaded = await uploadEvidence(
      actors.supplierAClient,
      shipmentId,
      PNG_BYTES,
      { filename: 'pickup.png', contentType: 'image/png' }
    );

    const res = await actors.supplierAClient.agent
      .get(`/api/evidence/${uploaded.body.evidence._id}/download`)
      .buffer(true);

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^image\/png/);
    expect(res.headers['content-disposition']).toMatch(
      /^attachment; filename="pickup\.png"$/
    );
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(Buffer.isBuffer(res.body)).toBe(true);
    expect(Buffer.compare(res.body, PNG_BYTES)).toBe(0);
  });

  it('accepts a PDF and reports it as application/pdf', async () => {
    const actors = await seedActors();
    const { shipmentId } = await seedReceivedShipment(actors);

    const res = await uploadEvidence(
      actors.supplierAClient,
      shipmentId,
      PDF_BYTES,
      { filename: 'invoice.pdf', contentType: 'application/pdf' }
    );

    expect(res.status).toBe(201);
    expect(res.body.evidence.mimeType).toBe('application/pdf');
    expect(res.body.evidence.sha256).toBe(
      crypto.createHash('sha256').update(PDF_BYTES).digest('hex')
    );
  });

  it('lists uploaded evidence newest first', async () => {
    const actors = await seedActors();
    const { shipmentId } = await seedReceivedShipment(actors);

    await uploadEvidence(actors.supplierAClient, shipmentId, PNG_BYTES, {
      filename: 'one.png',
      contentType: 'image/png',
    });
    await uploadEvidence(actors.supplierAClient, shipmentId, PDF_BYTES, {
      filename: 'two.pdf',
      contentType: 'application/pdf',
    });

    const res = await actors.supplierAClient.agent.get(
      `/api/shipments/${shipmentId}/evidence`
    );

    expect(res.status).toBe(200);
    expect(res.body.evidence).toHaveLength(2);
    expect(res.body.evidence[0].data).toBeUndefined();
    expect(res.body.evidence.map((item) => item.originalName).sort()).toEqual([
      'one.png',
      'two.pdf',
    ]);
  });
});

describe('upload validation', () => {
  it('rejects a text file renamed to .png', async () => {
    const actors = await seedActors();
    const { shipmentId } = await seedReceivedShipment(actors);

    const res = await uploadEvidence(
      actors.supplierAClient,
      shipmentId,
      Buffer.from('plain text pretending to be a png'),
      { filename: 'malware.png', contentType: 'image/png' }
    );

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_FILE_TYPE');
    expect(await Evidence.countDocuments({})).toBe(0);
  });

  it('rejects a declared type that contradicts the bytes', async () => {
    const actors = await seedActors();
    const { shipmentId } = await seedReceivedShipment(actors);

    const res = await uploadEvidence(
      actors.supplierAClient,
      shipmentId,
      PNG_BYTES,
      { filename: 'photo.pdf', contentType: 'application/pdf' }
    );

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_FILE_TYPE');
  });

  it('rejects a disallowed type even when the bytes are recognised', async () => {
    const actors = await seedActors();
    const { shipmentId } = await seedReceivedShipment(actors);

    const res = await uploadEvidence(
      actors.supplierAClient,
      shipmentId,
      Buffer.from('GIF89a-not-allowed'),
      { filename: 'anim.gif', contentType: 'image/gif' }
    );

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_FILE_TYPE');
  });
});

describe('evidence scoping', () => {
  it('hides another supplier\'s shipment from upload, list and download', async () => {
    const actors = await seedActors();
    const { shipmentId } = await seedReceivedShipment(actors);

    const uploaded = await uploadEvidence(
      actors.supplierAClient,
      shipmentId,
      PNG_BYTES,
      { filename: 'pickup.png', contentType: 'image/png' }
    );
    expect(uploaded.status).toBe(201);

    const evidenceId = uploaded.body.evidence._id;

    const upload = await uploadEvidence(actors.supplierBClient, shipmentId, PNG_BYTES, {
      filename: 'pickup.png',
      contentType: 'image/png',
    });

    expect(upload.status).toBe(404);
    expect(upload.body.error.code).toBe('SHIPMENT_NOT_FOUND');

    const list = await actors.supplierBClient.agent.get(
      `/api/shipments/${shipmentId}/evidence`
    );
    expect(list.status).toBe(404);

    const download = await actors.supplierBClient.agent.get(
      `/api/evidence/${evidenceId}/download`
    );
    expect(download.status).toBe(404);
  });

  it('requires authentication to upload', async () => {
    const actors = await seedActors();
    const { shipmentId } = await seedReceivedShipment(actors);

    const res = await request(app)
      .post(`/api/shipments/${shipmentId}/evidence`)
      .attach('file', PNG_BYTES, { filename: 'pickup.png', contentType: 'image/png' });

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });
});

describe('GET /api/verify/:token', () => {
  it('verifies publicly with safe fields only', async () => {
    const actors = await seedActors();
    const { shipmentId, shipment } = await seedReceivedShipment(actors);

    await uploadEvidence(actors.supplierAClient, shipmentId, PNG_BYTES, {
      filename: 'pickup.png',
      contentType: 'image/png',
    });

    const res = await request(app).get(`/api/verify/${shipment.publicVerifyToken}`);

    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual([
      'chainHeadSignature',
      'firstBrokenSeq',
      'headHash',
      'poNumber',
      'reason',
      'signatureValid',
      'status',
      'totalEvents',
      'valid',
      'verifiedAt',
    ]);
    expect(res.body.chainHeadSignature).toMatch(/^[0-9a-f]{64}$/);
    expect(res.body.signatureValid).toBe(true);
    expect(res.body).toMatchObject({
      valid: true,
      poNumber: 'PO-EV-1',
      status: 'received',
      totalEvents: 3,
      firstBrokenSeq: null,
      reason: null,
    });
    expect(res.body.headHash).toMatch(/^[0-9a-f]{64}$/);
    expect(Number.isNaN(Date.parse(res.body.verifiedAt))).toBe(false);

    // No private detail of any kind.
    const serialised = JSON.stringify(res.body);
    expect(serialised).not.toMatch(/supplier-a@example\.com/);
    expect(serialised).not.toMatch(/unitPriceCents|caption|evidenceId|items/);
    expect(res.body.items).toBeUndefined();
    expect(res.body.comments).toBeUndefined();
    expect(res.body.supplier).toBeUndefined();
  });

  it('returns 404 for an unknown token', async () => {
    const res = await request(app).get('/api/verify/deadbeefdeadbeef');

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('VERIFY_TOKEN_NOT_FOUND');
  });

  it('reports a tampered chain without leaking detail', async () => {
    const actors = await seedActors();
    const { shipmentId, shipment } = await seedReceivedShipment(actors);

    const first = await AuditEvent.findOne({ shipment: shipmentId, seq: 1 });

    await AuditEvent.collection.updateOne(
      { _id: first._id },
      { $set: { payload: { poNumber: 'FORGED' } } }
    );

    const res = await request(app).get(`/api/verify/${shipment.publicVerifyToken}`);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      valid: false,
      firstBrokenSeq: 1,
      reason: 'HASH_MISMATCH',
      totalEvents: 2,
    });
    expect(JSON.stringify(res.body)).not.toMatch(/FORGED/);
  });
});
