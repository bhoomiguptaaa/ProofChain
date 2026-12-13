'use strict';

const bcrypt = require('bcryptjs');

const User = require('../models/User');
const Shipment = require('../models/Shipment');
const Dispute = require('../models/Dispute');
const { createShipment, receiveShipment } = require('../services/shipment.service');
const { addDisputeComment } = require('../services/dispute.service');

const SALT_ROUNDS = 12;
const DEMO_PASSWORD = 'DemoPassword123!';

const SUPPLIER_EMAIL = 'supplier@proofchain.local';
const PROCUREMENT_EMAIL = 'procurement@proofchain.local';
const WAREHOUSE_EMAIL = 'warehouse@proofchain.local';

const DEMO_USERS = [
  { email: PROCUREMENT_EMAIL, name: 'Priya Procurement', role: 'procurement' },
  { email: WAREHOUSE_EMAIL, name: 'Vikram Warehouse', role: 'warehouse' },
  { email: SUPPLIER_EMAIL, name: 'Apex Logistics Supplier', role: 'supplier' },
  { email: 'admin@proofchain.local', name: 'Site Admin', role: 'admin' },
];

const PO_DISPUTED = 'PO-2026-1001';
const PO_CLEAN = 'PO-2026-1002';

const SUPPLIER_RESPONSE =
  'Apex Logistics confirms dispatch of 470 valves against this PO. Ten units were ' +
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
 * Seeds demo users plus two shipments. Everything is keyed on stable natural
 * keys (email, PO number), so running it again creates nothing and never
 * rewrites an existing chain.
 *
 * Expects an open mongoose connection; the CLI `main()` owns it.
 *
 * @returns {Promise<object>} summary of what exists after the run
 */
async function seedDemo() {
  const accounts = [];
  const byRole = {};

  for (const spec of DEMO_USERS) {
    const result = await ensureUser(spec);

    accounts.push({
      email: spec.email,
      name: spec.name,
      role: spec.role,
      created: result.created,
      roleMismatch: result.roleMismatch,
    });

    byRole[spec.role] = result.user;
  }

  const procurementActor = {
    id: byRole.procurement._id,
    role: byRole.procurement.role,
  };
  const warehouseActor = {
    id: byRole.warehouse._id,
    role: byRole.warehouse.role,
  };
  const supplierActor = { id: byRole.supplier._id, role: byRole.supplier.role };

  // PO 1: shortage + damage, auto-dispute, supplier reply --------------------
  let disputed = await Shipment.findOne({ poNumber: PO_DISPUTED });
  let disputedCreated = false;

  if (!disputed) {
    disputed = await createShipment(procurementActor, {
      poNumber: PO_DISPUTED,
      supplierId: byRole.supplier._id,
      items: [
        {
          sku: 'SKU-VALVE-01',
          name: 'Industrial gate valve, DN50',
          unitPriceCents: 1000,
          orderedQty: 500,
        },
      ],
    });

    const receipt = await receiveShipment(warehouseActor, disputed._id, {
      items: [{ sku: 'SKU-VALVE-01', receivedQty: 460, damagedQty: 10 }],
      note: 'Two pallets arrived crushed; 10 valves dented.',
    });

    disputed = receipt.shipment;

    if (receipt.dispute) {
      await addDisputeComment(supplierActor, receipt.dispute._id, {
        message: SUPPLIER_RESPONSE,
      });
    }

    disputedCreated = true;
  }

  // PO 2: clean receipt ------------------------------------------------------
  let clean = await Shipment.findOne({ poNumber: PO_CLEAN });
  let cleanCreated = false;

  if (!clean) {
    clean = await createShipment(procurementActor, {
      poNumber: PO_CLEAN,
      supplierId: byRole.supplier._id,
      items: [
        {
          sku: 'SKU-SEAL-02',
          name: 'Valve seal kit, EPDM',
          unitPriceCents: 250,
          orderedQty: 200,
        },
      ],
    });

    const receipt = await receiveShipment(warehouseActor, clean._id, {
      items: [{ sku: 'SKU-SEAL-02', receivedQty: 200, damagedQty: 0 }],
    });

    clean = receipt.shipment;
    cleanCreated = true;
  }

  const disputedDispute = await Dispute.findOne({ shipment: disputed._id }).lean();

  return {
    accounts,
    disputed: {
      poNumber: disputed.poNumber,
      created: disputedCreated,
      status: disputed.status,
      financialExposureCents: disputed.financialExposureCents,
      publicVerifyToken: disputed.publicVerifyToken,
      disputeStatus: disputedDispute ? disputedDispute.status : null,
    },
    clean: {
      poNumber: clean.poNumber,
      created: cleanCreated,
      status: clean.status,
      hasDispute: Boolean(await Dispute.exists({ shipment: clean._id })),
    },
  };
}

function printSummary(summary) {
  console.log('[seed] Demo data ready (idempotent - re-running changes nothing).');
  console.log('');
  console.log('[seed] Demo accounts');
  console.log(`[seed]   password for all four: ${DEMO_PASSWORD}`);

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

  for (const shipment of [summary.disputed, summary.clean]) {
    const state = shipment.created ? 'created' : 'already existed';
    console.log(
      `[seed]   ${shipment.poNumber}: status=${shipment.status} (${state})`
    );
  }

  console.log(
    `[seed]   ${summary.disputed.poNumber}: exposure=${money(
      summary.disputed.financialExposureCents
    )}, dispute=${summary.disputed.disputeStatus || 'none'}`
  );
  console.log(
    `[seed]   ${summary.clean.poNumber}: dispute=${summary.clean.hasDispute ? 'yes' : 'none'}`
  );
  console.log('');
  console.log(
    `[seed] Public verify token for ${summary.disputed.poNumber}: ${summary.disputed.publicVerifyToken}`
  );
  console.log(`[seed] Public verifier: GET /api/verify/<token>`);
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
