'use strict';

const bcrypt = require('bcryptjs');

const User = require('../models/User');
const Shipment = require('../models/Shipment');
const Dispute = require('../models/Dispute');
const Evidence = require('../models/Evidence');
const {
  createShipment,
  receiveShipment,
  recordSupplierClaim,
} = require('../services/shipment.service');
const { addDisputeComment, updateDisputeStatus } = require('../services/dispute.service');
const { uploadEvidence } = require('../services/evidence.service');
const {
  setSignatureSecret,
  verifyChain,
  verifyShipmentHeadSignature,
} = require('../services/auditChain.service');
const { buildDamagedPalletPng, buildIntakeTallyPng } = require('./demoEvidence');

const SALT_ROUNDS = 12;
const DEMO_PASSWORD = 'DemoPassword123!';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const SUPPLIERS = [
  {
    key: 'apex',
    email: 'supplier@proofchain.local',
    name: 'Apex Logistics',
  },
  {
    key: 'meridian',
    email: 'meridian@proofchain.local',
    name: 'Meridian Freight',
  },
  {
    key: 'nordic',
    email: 'nordic@proofchain.local',
    name: 'Nordic ColdChain',
  },
];

const STAFF = [
  { email: 'procurement@proofchain.local', name: 'Priya Procurement', role: 'procurement' },
  { email: 'warehouse@proofchain.local', name: 'Vikram Warehouse', role: 'warehouse' },
  { email: 'admin@proofchain.local', name: 'Site Admin', role: 'admin' },
];

/** Every demo account, in one list, so callers can enumerate them. */
const DEMO_USERS = [
  ...STAFF,
  ...SUPPLIERS.map((supplier) => ({
    email: supplier.email,
    name: supplier.name,
    role: 'supplier',
  })),
];

const EVIDENCE_CAPTION = 'Damaged pallet photo — Bay 4 receiving';
const EVIDENCE_FILENAME = 'damaged-pallet-bay4.png';

/** The second evidence pair: how the warehouse actually counted the delivery. */
const TALLY_CAPTION = 'Warehouse intake tally sheet — 280 of 300 units counted';
const TALLY_FILENAME = 'intake-tally-2026-1003.png';
const DOCK_CAPTION = 'Dock B arrival pallet condition';
const DOCK_FILENAME = 'dock-b-arrival-pallet.png';

const SUPPLIER_RESPONSE =
  'Apex Logistics confirms dispatch of 500 valves against this PO. Ten units were ' +
  'damaged when two pallets were crushed in transit; a replacement claim has been ' +
  'filed with the carrier under reference APX-4471.';

function money(cents) {
  return `$${(cents / 100).toFixed(2)}`;
}

/** Creates the account, or returns the existing one untouched. */
async function ensureUser({ name, email, role }) {
  const existing = await User.findOne({ email });

  if (existing) {
    return { user: existing, created: false, roleMismatch: existing.role !== role };
  }

  const passwordHash = await bcrypt.hash(DEMO_PASSWORD, SALT_ROUNDS);
  const user = await User.create({ name, email, passwordHash, role });

  return { user, created: true, roleMismatch: false };
}

/**
 * Pins a document's bookkeeping timestamps to a seeded instant. The hash chain
 * owns its own time via event timestamps; this only stops the dashboard from
 * claiming five days of history happened "just now". Nothing digest-covered is
 * touched, so verification is unaffected.
 */
async function backdate(model, id, when) {
  await model.collection.updateOne(
    { _id: id },
    { $set: { createdAt: when, updatedAt: when } }
  );
}

/**
 * Records the supplier's declared quantity if the shipment has none yet. Only
 * reachable on a database seeded by an older version, where the claimed
 * quantity was missing; it appends a real chain event, never an edit.
 *
 * @returns {Promise<object>} the (possibly updated) shipment
 */
async function ensureSupplierClaim(shipment, actor, declaredQty, when) {
  const declared = shipment.items.some(
    (item) => item.supplierDeclaredQty !== null && item.supplierDeclaredQty !== undefined
  );

  if (declared) {
    return shipment;
  }

  return recordSupplierClaim(actor, shipment._id, {
    items: [{ sku: shipment.items[0].sku, supplierDeclaredQty: declaredQty }],
    eventTimestamp: when,
  });
}

/**
 * Uploads the demo evidence files to a shipment that has none. The bytes are
 * generated PNGs written through the normal upload path, so they land in the
 * uploads directory with a SHA-256 already committed to the audit chain.
 *
 * @param {object} shipment
 * @param {{ id: unknown, role: string }} actor
 * @param {{ buffer: Buffer, mimetype: string, originalname: string, caption: string }[]} files
 * @param {Date} when
 * @returns {Promise<boolean>} whether anything was uploaded
 */
async function ensureEvidence(shipment, actor, files, when) {
  const existing = await Evidence.exists({ shipment: shipment._id });

  if (existing) {
    return false;
  }

  for (const file of files) {
    await uploadEvidence(
      actor,
      shipment._id,
      {
        buffer: file.buffer,
        mimetype: file.mimetype,
        originalname: file.originalname,
      },
      file.caption,
      { eventTimestamp: when }
    );
  }

  return true;
}

/**
 * Seeds the demo dataset: six accounts, three suppliers, five shipments in every
 * state, one evidence photo, one resolved dispute.
 *
 * Everything is keyed on stable natural keys (email, PO number), so running it
 * again creates nothing and never rewrites an existing chain. When a shipment is
 * created, every event gets an explicit historical timestamp so the timeline
 * reads realistically and still verifies bit-for-bit.
 *
 * Expects an open mongoose connection; the CLI `main()` owns it.
 *
 * @returns {Promise<object>} summary of what exists after the run
 */
async function seedDemo() {
  const now = Date.now();
  const at = (offsetMs) => new Date(now - offsetMs);

  const accounts = [];
  const byKey = {};

  for (const spec of [...STAFF, ...SUPPLIERS.map((s) => ({ ...s, role: 'supplier' }))]) {
    const result = await ensureUser(spec);

    accounts.push({
      email: spec.email,
      name: spec.name,
      role: spec.role,
      created: result.created,
      roleMismatch: result.roleMismatch,
    });

    byKey[spec.key || spec.role] = result.user;
  }

  const procurementActor = {
    id: byKey.procurement._id,
    role: byKey.procurement.role,
  };
  const warehouseActor = {
    id: byKey.warehouse._id,
    role: byKey.warehouse.role,
  };
  const apexActor = { id: byKey.apex._id, role: 'supplier' };
  const meridianActor = { id: byKey.meridian._id, role: 'supplier' };

  const shipments = [];

  /* PO-2026-1001: declared, short, damaged, disputed, referenced ------- */
  {
    const poNumber = 'PO-2026-1001';
    const created = at(5 * DAY);
    const claimed = at(5 * DAY - 3 * HOUR);
    const received = at(4 * DAY);
    const evidenced = at(4 * DAY - 2 * HOUR);
    const responded = at(3 * DAY);

    let shipment = await Shipment.findOne({ poNumber });
    let createdNow = false;

    if (!shipment) {
      shipment = await createShipment(procurementActor, {
        poNumber,
        supplierId: byKey.apex._id,
        items: [
          {
            sku: 'SKU-VALVE-01',
            name: 'Industrial gate valve, DN50',
            unitPriceCents: 1000,
            orderedQty: 500,
          },
        ],
        eventTimestamp: created,
      });

      shipment = await recordSupplierClaim(apexActor, shipment._id, {
        items: [{ sku: 'SKU-VALVE-01', supplierDeclaredQty: 500 }],
        eventTimestamp: claimed,
      });

      const receipt = await receiveShipment(warehouseActor, shipment._id, {
        items: [{ sku: 'SKU-VALVE-01', receivedQty: 460, damagedQty: 10 }],
        note: 'Two pallets arrived crushed; 10 valves dented.',
        eventTimestamp: received,
      });

      shipment = receipt.shipment;

      await uploadEvidence(
        warehouseActor,
        shipment._id,
        {
          buffer: buildDamagedPalletPng(),
          mimetype: 'image/png',
          originalname: EVIDENCE_FILENAME,
        },
        EVIDENCE_CAPTION,
        { eventTimestamp: evidenced }
      );

      if (receipt.dispute) {
        await addDisputeComment(apexActor, receipt.dispute._id, {
          message: SUPPLIER_RESPONSE,
          eventTimestamp: responded,
        });

        await backdate(Dispute, receipt.dispute._id, received);
      }

      await backdate(Shipment, shipment._id, created);
      createdNow = true;
    }

    // Older demo databases may predate the structured claim.
    shipment = await ensureSupplierClaim(shipment, apexActor, 500, claimed);

    const dispute = await Dispute.findOne({ shipment: shipment._id }).lean();
    const evidenceCount = await Evidence.countDocuments({ shipment: shipment._id });

    shipments.push({
      poNumber,
      created: createdNow,
      status: shipment.status,
      financialExposureCents: shipment.financialExposureCents,
      publicVerifyToken: shipment.publicVerifyToken,
      disputeStatus: dispute ? dispute.status : null,
      resolutionOutcome: dispute ? dispute.resolutionOutcome : null,
      resolutionAmount: dispute ? dispute.resolutionAmount : null,
      supplierDeclaredQty: shipment.items[0]
        ? shipment.items[0].supplierDeclaredQty
        : null,
      evidenceCount,
    });
  }

  /* PO-2026-1002: clean delivery --------------------------------------- */
  {
    const poNumber = 'PO-2026-1002';
    const created = at(3 * DAY);
    const received = at(3 * DAY - 6 * HOUR);

    let shipment = await Shipment.findOne({ poNumber });
    let createdNow = false;

    if (!shipment) {
      shipment = await createShipment(procurementActor, {
        poNumber,
        supplierId: byKey.apex._id,
        items: [
          {
            sku: 'SKU-SEAL-02',
            name: 'Valve seal kit, EPDM',
            unitPriceCents: 250,
            orderedQty: 200,
          },
        ],
        eventTimestamp: created,
      });

      const receipt = await receiveShipment(warehouseActor, shipment._id, {
        items: [{ sku: 'SKU-SEAL-02', receivedQty: 200, damagedQty: 0 }],
        eventTimestamp: received,
      });

      shipment = receipt.shipment;
      await backdate(Shipment, shipment._id, created);
      createdNow = true;
    }

    shipments.push({
      poNumber,
      created: createdNow,
      status: shipment.status,
      financialExposureCents: shipment.financialExposureCents,
      publicVerifyToken: shipment.publicVerifyToken,
      disputeStatus: (await Dispute.exists({ shipment: shipment._id }))
        ? 'open'
        : null,
      resolutionOutcome: null,
      resolutionAmount: null,
      supplierDeclaredQty: shipment.items[0]
        ? shipment.items[0].supplierDeclaredQty
        : null,
      evidenceCount: await Evidence.countDocuments({ shipment: shipment._id }),
    });
  }

  /* PO-2026-1003: second supplier, open dispute ------------------------ */
  {
    const poNumber = 'PO-2026-1003';
    const created = at(DAY + 4 * HOUR);
    const claimed = at(DAY + 6 * HOUR);
    const received = at(6 * HOUR);
    const evidenced = at(5 * HOUR);

    let shipment = await Shipment.findOne({ poNumber });
    let createdNow = false;

    if (!shipment) {
      shipment = await createShipment(procurementActor, {
        poNumber,
        supplierId: byKey.meridian._id,
        items: [
          {
            sku: 'SKU-MIX-03',
            name: 'Thermostatic mixing valve, DN32',
            unitPriceCents: 1500,
            orderedQty: 300,
          },
        ],
        eventTimestamp: created,
      });

      // The supplier declares the full 300, the warehouse counts 280: that
      // 20-unit gap is the conflict this PO demonstrates.
      shipment = await recordSupplierClaim(meridianActor, shipment._id, {
        items: [{ sku: 'SKU-MIX-03', supplierDeclaredQty: 300 }],
        eventTimestamp: claimed,
      });

      const receipt = await receiveShipment(warehouseActor, shipment._id, {
        items: [{ sku: 'SKU-MIX-03', receivedQty: 280, damagedQty: 5 }],
        note: 'Five cartons dented in transit; twenty units not on the pallet.',
        eventTimestamp: received,
      });

      shipment = receipt.shipment;

      if (receipt.dispute) {
        await backdate(Dispute, receipt.dispute._id, received);
      }

      await backdate(Shipment, shipment._id, created);
      createdNow = true;
    }

    // Older demo databases may predate the structured claim.
    shipment = await ensureSupplierClaim(shipment, meridianActor, 300, claimed);

    // Two generated PNGs on disk: the tally sheet and the dock-side photo.
    await ensureEvidence(
      shipment,
      warehouseActor,
      [
        {
          buffer: buildIntakeTallyPng(),
          mimetype: 'image/png',
          originalname: TALLY_FILENAME,
          caption: TALLY_CAPTION,
        },
        {
          buffer: buildDamagedPalletPng(),
          mimetype: 'image/png',
          originalname: DOCK_FILENAME,
          caption: DOCK_CAPTION,
        },
      ],
      evidenced
    );

    const dispute = await Dispute.findOne({ shipment: shipment._id }).lean();

    shipments.push({
      poNumber,
      created: createdNow,
      status: shipment.status,
      financialExposureCents: shipment.financialExposureCents,
      publicVerifyToken: shipment.publicVerifyToken,
      disputeStatus: dispute ? dispute.status : null,
      resolutionOutcome: dispute ? dispute.resolutionOutcome : null,
      resolutionAmount: dispute ? dispute.resolutionAmount : null,
      supplierDeclaredQty: shipment.items[0]
        ? shipment.items[0].supplierDeclaredQty
        : null,
      evidenceCount: await Evidence.countDocuments({ shipment: shipment._id }),
    });
  }

  /* PO-2026-1004: resolved with a credit note -------------------------- */
  {
    const poNumber = 'PO-2026-1004';
    const created = at(2 * DAY);
    const received = at(DAY + 8 * HOUR);
    const resolved = at(20 * HOUR);

    let shipment = await Shipment.findOne({ poNumber });
    let createdNow = false;

    if (!shipment) {
      shipment = await createShipment(procurementActor, {
        poNumber,
        supplierId: byKey.nordic._id,
        items: [
          {
            sku: 'SKU-SENSOR-04',
            name: 'Cold-chain temperature sensor',
            unitPriceCents: 2000,
            orderedQty: 120,
          },
        ],
        eventTimestamp: created,
      });

      const receipt = await receiveShipment(warehouseActor, shipment._id, {
        items: [{ sku: 'SKU-SENSOR-04', receivedQty: 115, damagedQty: 0 }],
        note: 'One inner carton of five sensors was never loaded.',
        eventTimestamp: received,
      });

      shipment = receipt.shipment;

      if (receipt.dispute) {
        await backdate(Dispute, receipt.dispute._id, received);

        await updateDisputeStatus(procurementActor, receipt.dispute._id, {
          status: 'resolved',
          note: 'Supplier issued a credit note for the five undelivered sensors.',
          resolutionOutcome: 'credit_note',
          resolutionAmount: 100,
          eventTimestamp: resolved,
        });
      }

      shipment = await Shipment.findById(shipment._id);
      await backdate(Shipment, shipment._id, created);
      createdNow = true;
    }

    const dispute = await Dispute.findOne({ shipment: shipment._id }).lean();

    shipments.push({
      poNumber,
      created: createdNow,
      status: shipment.status,
      financialExposureCents: shipment.financialExposureCents,
      publicVerifyToken: shipment.publicVerifyToken,
      disputeStatus: dispute ? dispute.status : null,
      resolutionOutcome: dispute ? dispute.resolutionOutcome : null,
      resolutionAmount: dispute ? dispute.resolutionAmount : null,
      supplierDeclaredQty: shipment.items[0]
        ? shipment.items[0].supplierDeclaredQty
        : null,
      evidenceCount: await Evidence.countDocuments({ shipment: shipment._id }),
    });
  }

  /* PO-2026-1005: awaiting the warehouse ------------------------------- */
  {
    const poNumber = 'PO-2026-1005';
    const created = at(2 * HOUR);

    let shipment = await Shipment.findOne({ poNumber });
    let createdNow = false;

    if (!shipment) {
      shipment = await createShipment(procurementActor, {
        poNumber,
        supplierId: byKey.meridian._id,
        items: [
          {
            sku: 'SKU-GASKET-05',
            name: 'Flange gasket, graphite',
            unitPriceCents: 800,
            orderedQty: 400,
          },
        ],
        eventTimestamp: created,
      });

      await backdate(Shipment, shipment._id, created);
      createdNow = true;
    }

    shipments.push({
      poNumber,
      created: createdNow,
      status: shipment.status,
      financialExposureCents: shipment.financialExposureCents,
      publicVerifyToken: shipment.publicVerifyToken,
      disputeStatus: null,
      resolutionOutcome: null,
      resolutionAmount: null,
      supplierDeclaredQty: shipment.items[0]
        ? shipment.items[0].supplierDeclaredQty
        : null,
      evidenceCount: await Evidence.countDocuments({ shipment: shipment._id }),
    });
  }

  // Every seeded shipment must verify cleanly, signature included. A seed that
  // produced an unverifiable history would poison every later demo.
  const verification = [];

  for (const entry of shipments) {
    const shipment = await Shipment.findOne({ poNumber: entry.poNumber });
    const chain = await verifyChain(shipment._id);

    verification.push({
      poNumber: entry.poNumber,
      chainValid: Boolean(chain.valid),
      totalEvents: chain.totalEvents,
      signatureValid: verifyShipmentHeadSignature(shipment),
    });
  }

  const unhealthy = verification.filter(
    (entry) => !entry.chainValid || !entry.signatureValid
  );

  if (unhealthy.length > 0) {
    throw new Error(
      `seedDemo: chain verification failed for ${unhealthy
        .map((entry) => entry.poNumber)
        .join(', ')}`
    );
  }

  return { accounts, shipments, verification };
}

function printSummary(summary) {
  const evidenceTotal = summary.shipments.reduce(
    (total, shipment) => total + (shipment.evidenceCount || 0),
    0
  );
  console.log('[seed] Demo data ready (idempotent - re-running changes nothing).');
  console.log('');
  console.log('[seed] Demo accounts');
  console.log(`[seed]   password for all six: ${DEMO_PASSWORD}`);

  for (const account of summary.accounts) {
    const state = account.created ? 'created' : 'already existed';
    console.log(
      `[seed]   ${account.email.padEnd(32)} ${account.role.padEnd(12)} ${account.name} (${state})`
    );

    if (account.roleMismatch) {
      console.warn(
        `[seed]   warning: ${account.email} exists with a different role; left untouched`
      );
    }
  }

  console.log('');
  console.log('[seed] Shipments');

  for (const shipment of summary.shipments) {
    const state = shipment.created ? 'created' : 'already existed';
    const dispute = shipment.disputeStatus ? `, dispute=${shipment.disputeStatus}` : '';
    const resolution = shipment.resolutionOutcome
      ? `, ${shipment.resolutionOutcome} $${Number(shipment.resolutionAmount || 0).toFixed(2)}`
      : '';

    console.log(
      `[seed]   ${shipment.poNumber}: status=${shipment.status}, exposure=${money(
        shipment.financialExposureCents
      )}${dispute}${resolution} (${state})`
    );
  }

  console.log('');
  console.log('[seed] Chain verification');

  for (const entry of summary.verification) {
    console.log(
      `[seed]   ${entry.poNumber}: chain=${
        entry.chainValid ? 'valid' : 'INVALID'
      }, signature=${entry.signatureValid ? 'valid' : 'INVALID'}, events=${entry.totalEvents}`
    );
  }

  const disputed = summary.shipments.find((shipment) => shipment.disputeStatus);

  console.log('');
  console.log(`[seed] Evidence: ${evidenceTotal} file(s) in the uploads directory`);

  for (const shipment of summary.shipments) {
    if (shipment.evidenceCount > 0) {
      console.log(
        `[seed]   ${shipment.poNumber}: ${shipment.evidenceCount} file(s)`
      );
    }
  }

  console.log(`[seed]   ${EVIDENCE_FILENAME} - ${EVIDENCE_CAPTION}`);
  console.log(`[seed]   ${TALLY_FILENAME} - ${TALLY_CAPTION}`);
  console.log(`[seed]   ${DOCK_FILENAME} - ${DOCK_CAPTION}`);

  if (disputed) {
    console.log(
      `[seed] Public verify token for ${disputed.poNumber}: ${disputed.publicVerifyToken}`
    );
  }

  console.log('[seed] Public verifier: GET /api/verify/<token>');
}

/** CLI entrypoint: validates env, connects, seeds, prints, disconnects. */
async function main() {
  // Imported lazily so importing this module (for tests) never touches dotenv.
  const { loadEnv } = require('../config/env');
  const { connectDb, disconnectDb } = require('../config/db');

  let config;

  try {
    config = loadEnv();
  } catch (err) {
    console.error(`[seed] Invalid configuration, refusing to run.\n${err.message}`);
    process.exitCode = 1;
    return;
  }

  try {
    // Seeding writes chain heads, so the signing key must be the validated one.
    setSignatureSecret(config.HMAC_SECRET);

    await connectDb(config.MONGO_URI);

    const summary = await seedDemo();

    printSummary(summary);
  } catch (err) {
    console.error(`[seed] Failed: ${err.message}`);
    process.exitCode = 1;
  } finally {
    try {
      await disconnectDb();
    } catch (err) {
      console.error(`[seed] Failed to close the database connection: ${err.message}`);
      process.exitCode = 1;
    }
  }
}

if (require.main === module) {
  main();
}

module.exports = { seedDemo, main, DEMO_PASSWORD, DEMO_USERS };
