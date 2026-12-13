# ProofChain

[![CI](https://github.com/bhoomiguptaaa/ProofChain/actions/workflows/ci.yml/badge.svg)](https://github.com/bhoomiguptaaa/ProofChain/actions/workflows/ci.yml)

**Tamper-evident shipment delivery tracking.** ProofChain turns a purchase order, its warehouse
receipt, the resulting discrepancy and every follow-up action into a SHA-256 hash chain that can be
re-verified at any time — by the participants, or by anyone holding a shipment's public proof token.

Every shipment keeps an append-only audit log. Each event commits to the digest of the event before
it, so editing, reordering or deleting history no longer reproduces the stored head hash and is
reported at the exact broken sequence number. Receipts are reconciled against the PO automatically,
a discrepancy opens a dispute without anyone clicking "create", and the whole record can be verified
without an account.

> **Scope of the cryptography.** Hashing is used for *tamper evidence*, not consensus. The chain is
> stored in MongoDB and verified by the server; whoever controls the database and the code can
> rewrite history and recompute a matching chain. ProofChain is not a blockchain, has no distributed
> ledger, no mining and no smart contracts — it is a practical integrity log with a strong detection
> story.

## Live Demo

**<https://proof-chain-mu.vercel.app>**

The API runs on Render's free tier, which spins down when idle, so the **first request after a quiet
period can take ~30–50 seconds** while the server wakes up. **1-click demo login buttons** are
available on [`/login`](https://proof-chain-mu.vercel.app/login), and **Try a sample proof** is
available on [`/verify`](https://proof-chain-mu.vercel.app/verify) to test verification without an
account.

### Demo Credentials

All seeded accounts share the password **`DemoPassword123!`**.

| Email | Role | What it can do |
| --- | --- | --- |
| `procurement@proofchain.local` | procurement | Create purchase orders, resolve disputes, download reports |
| `warehouse@proofchain.local` | warehouse | Record receipts; shortages and damage auto-open a dispute |
| `supplier@proofchain.local` | supplier | See own shipments, declare dispatch quantities, comment on disputes |
| `admin@proofchain.local` | admin | Everything above, across all shipments, plus tamper demo controls |

---

## Core Features

| Feature | What it does |
| --- | --- |
| **PO → Receive → Auto-Reconciliation → Auto-Dispute** | Procurement raises a PO; the warehouse records received and damaged quantities. Missing units, exposure in integer cents, and the `DISCREPANCY_DETECTED` → `DISPUTE_OPENED` events are produced by the server, not by a user. |
| **Hash-Chained Evidence Timeline** | Ordered events (`#seq`, type, actor role, timestamp, `prevHash`, `hash`, `fileHash`) with auto-verification on load and an on-demand **Verify chain** check that recomputes the chain and compares it to the cached head. |
| **MongoDB-Backed Evidence with Hashed Bytes** | JPEG/PNG/WebP/PDF uploads (up to 5 MB) are buffered in memory via Multer, sniffed by magic bytes, SHA-256 hashed, stored as binary `Buffer`s in MongoDB (`Evidence.data`), and bound to an `EVIDENCE_UPLOADED` chain event. |
| **Dispute Collaboration Room + PDF Report** | Comment thread and status workflow (`open`, `supplier_responded`, `under_review`, `escalated`, `resolved` with required outcome and resolution amount) — all recorded on the chain. Download a discrepancy report as `proofchain-<po>-report.pdf`. |
| **Public Proof Verifier** | `/verify` and `/verify/:token` need no session: click **Try a sample proof** or paste a token to get a green *Chain valid* or red *Integrity compromised* card with PO number, status, event count, head hash, and HMAC head signature verdict. No prices, suppliers, comments, or evidence are exposed. |
| **Three-Way Reconciliation Hero** | The shipment page leads with **Ordered → Supplier Declared → Warehouse Received**, highlighting declared-vs-received mismatches in red with unit delta badges and exposure callouts. |
| **Signed Chain Heads & JSON Receipt** | Each shipment's head is sealed with an **HMAC-SHA256** signature the server can re-check, and the proof can be downloaded as a signed JSON receipt alongside the PDF report. |
| **Structured Supplier Claims** | `PATCH /api/shipments/:id/supplier-claim` records a supplier's own per-SKU declaration as `SUPPLIER_CLAIM_RECORDED` instead of overwriting the warehouse's counts. |
| **Admin-Only Tamper Demo Controls** | An **admin** can break or repair a single event without recomputing its hash, then watch **Verify chain** flip between *Chain valid ✓* and `Broken at #n · HASH_MISMATCH` with an explanation. Disabled unless `ENABLE_TAMPER_DEMO=true`. |
| **1-Click Demo Login** | The sign-in page drops reviewers straight into any of the four seeded roles; no credentials to type while demoing. |

---

## Application Architecture

```text
React 18 + Vite Client (Vercel, /api/* rewrite)
        │  HTTPS + JWT + double-submit CSRF
        ▼
Express Routes & Middleware (auth, RBAC, CSRF, Zod validation, Multer memory upload)
        │  controller dispatch
        ▼
Services (shipment, dispute, evidence, report / PDFKit, auditChain)
        │  canonicalize → SHA-256 hash chain (prevHash → hash) + HMAC-SHA256 tip signature
        ▼
MongoDB Atlas (Shipments, AuditEvents, Disputes, Binary Evidence Buffers, Users)
```

### Folder Structure

```text
ProofChain/
├── client/src/
│   ├── api/                 # Axios client + CSRF interceptor & endpoint wrappers
│   ├── app/                 # AuthContext session provider
│   ├── components/
│   │   ├── layout/          # Header, Footer, Layout, ProtectedRoute guards
│   │   └── shipment/        # ChainTimeline, DisputeRoom, EvidenceManager, ReceiptForm, StatusBadge, helpers
│   ├── pages/               # Home, Login, Register, Dashboard, ShipmentDetail, PublicVerify
│   └── styles/              # Design tokens and application CSS
└── server/src/
    ├── config/              # Zod-validated env loader and Mongoose connection
    ├── controllers/         # HTTP handlers for auth, shipments, disputes, evidence
    ├── middleware/          # JWT auth, role checks, double-submit CSRF, Multer magic-byte upload, errors
    ├── models/              # User, Shipment, AuditEvent, Dispute, Evidence (binary Buffer data)
    ├── routes/              # auth, shipments, disputes, evidence, users, verify, public routers
    ├── scripts/             # seedDemo.js (--reset & auto-repair), demoEvidence.js, seedAdmin.js
    ├── services/            # auditChain, auth, shipment, dispute, evidence, report (PDFKit)
    ├── utils/               # canonicalJson (deterministic SHA-256 input serialization)
    └── validators/          # Zod schemas for auth, shipments, supplier claims, and dispute resolution
```

### End-to-End Request Flow (`receipt → reconciliation → audit event → dispute`)

When the warehouse submits a counted receipt to `POST /api/shipments/:id/receive`, the shipment service
reconciles ordered, supplier-declared, and received quantities per SKU against a zero-discrepancy
tolerance, computing missing units, damaged units, and financial exposure in integer cents. The audit
service canonicalizes the event payload with deterministic key ordering, links it to the previous
event's `prevHash`, computes the new SHA-256 digest (`RECEIPT_RECORDED`), and signs the updated
chain head (`{ shipmentId, lastEventSeq, chainHead }`) using HMAC-SHA256. Whenever missing or damaged
units exceed zero, reconciliation automatically opens a `Dispute` document with the snapshotted
exposure and appends `DISCREPANCY_DETECTED` and `DISPUTE_OPENED` audit events onto the same
hash chain before persisting the signed tip.

---

## Product Walkthrough

Captured from the live deployment (`https://proof-chain-mu.vercel.app`) across all five seeded POs:

- **`PO-2026-1001`** *(Apex Logistics — `disputed` / `supplier_responded`)*: 500 valves ordered (`$10.00` each), 500 supplier-declared, 460 received / 10 damaged / 40 missing = **`$500.00`** exposure, with 1 evidence PNG (`damaged-pallet-bay4.png`) and a supplier response in the dispute thread.
- **`PO-2026-1002`** *(Apex Logistics — `received`)*: 200 seal kits ordered, 200 received / 0 damaged = **`$0.00`** exposure (clean delivery, no dispute).
- **`PO-2026-1003`** *(Meridian Freight — `disputed` / `open`)*: 300 mixing valves ordered (`$15.00` each), 300 supplier-declared vs. 280 warehouse-received (20 missing, 5 damaged = **`$375.00`** exposure), showcasing the Three-Way Reconciliation mismatch card, 2 MongoDB-backed evidence PNGs (`intake-tally-2026-1003.png`, `dock-b-arrival-pallet.png`), the 7-event hash chain, **Try a sample proof**, and the admin tamper/restore demo.
- **`PO-2026-1004`** *(Nordic ColdChain — `resolved`)*: 120 cold-chain sensors ordered (`$20.00` each), 115 received / 5 missing = **`$100.00`** exposure, closed with resolution outcome **Credit note** and **`$100.00`** settled.
- **`PO-2026-1005`** *(Meridian Freight — `po_created`)*: 400 flange gaskets ordered (`$8.00` each), **`$0.00`** exposure, awaiting warehouse receipt (`—` in *Days open*).

**1. Shipments dashboard — real supplier names, exposure breakdown, and compact reconciliation alert**

![ProofChain dashboard showing KPI exposure cards ($875.00 open and $100.00 resolved), supplier exposure bar chart with real supplier names, compact single-row reconciliation alert, and shipments table](./docs/assets/dashboard.png)

**2. Three-way reconciliation & tamper detection (`PO-2026-1003`)**

![Animated walkthrough on PO-2026-1003 showing the 300 ordered vs 300 declared vs 280 received mismatch card, auto-verified green Chain valid badge, Simulate tamper breaking event #7 with HASH_MISMATCH, and Restore chain repairing the record](./docs/assets/reconciliation-and-tamper.gif)

**3. Evidence thumbnails, dispute summary, and status stepper (`PO-2026-1003`)**

![PO-2026-1003 detail view showing the three-way mismatch hero, MongoDB-backed evidence thumbnails and drag-and-drop uploader, full-width dispute summary callout, and dispute stepper](./docs/assets/dispute-evidence.png)

**4. Public proof verifier — signed out, zero sensitive data exposed**

![Public proof verifier showing Try a sample proof on PO-2026-1003 with Chain valid and HMAC-SHA256 Signature valid verdicts](./docs/assets/public-verify.png)

---

## Tech Stack

Versions are taken from `server/package.json` and `client/package.json`.

| Layer | Choice |
| --- | --- |
| Runtime | Node.js `>=20.19.0` (server) · `>=22.12.0` (client tooling) |
| Backend | Express `4.18.2`, `helmet`, `cors`, `cookie-parser`, `express-rate-limit` |
| Database | MongoDB via Mongoose `9.13.4` |
| Auth | `jsonwebtoken` `9.0.3` (HS256), `bcryptjs` `2.4.3` (12 salt rounds) |
| Validation | Zod `4.6.7` |
| Uploads & files | Multer `2.5.0` (`memoryStorage`, max 5 MB, stored as binary `Buffer` in MongoDB `Evidence.data`), PDFKit `0.15.2` |
| Frontend | React `18.3.1`, `react-dom` `18.3.1`, `react-router-dom` `6.30.6`, Axios `1.22.0` |
| Build tooling | Vite `8.4.2`, `@vitejs/plugin-react` `6.3.1` |
| Tests | Jest `30.5.2`, Supertest `7.3.2`, `mongodb-memory-server` `12.0.0` |

---

## Security Highlights

- **HttpOnly session cookie.** JWT (`HS256`, 2-hour expiry) in `proofchain_session` with
  `HttpOnly`, `SameSite=Lax`, `Path=/`, and `Secure` driven by `COOKIE_SECURE` (defaults to true in
  production). A malformed, expired or forged token always yields the same `401`.
- **Double-submit CSRF.** A JS-readable `proofchain_csrf` cookie plus an `x-csrf-token` header are
  required on every unsafe method, compared in constant time, and the `Origin` header must match
  `CLIENT_ORIGIN` — a foreign origin gets `403`.
- **Zod validation everywhere.** Bodies are parsed with strict schemas before they reach a service;
  validation failures return `400` with per-field `details`.
- **Magic-byte file inspection & MongoDB persistence.** The declared MIME type is never trusted:
  uploads are buffered in memory via Multer `memoryStorage`, validated by magic bytes (JPEG, PNG,
  WebP, or PDF up to 5 MB), hashed with SHA-256, and stored directly as binary `Buffer`s in MongoDB
  (`select: false` so listing stays lightweight).
- **Supplier ownership scoping.** Suppliers only ever list or read their own shipments; a
  cross-supplier id returns the same `404` as a nonexistent one, so existence is not disclosed.
- **Append-only audit events.** Events have no update or delete route, one slot per
  `(shipment, seq)` is enforced by a unique index, and the digest excludes `_id`/`__v` so a digest
  depends only on the event's meaning.
- **Rate limiting.** `300` requests / 15 min per IP across `/api`, `20` / 15 min on credential
  endpoints, `60` / 15 min on the public verifier.

---

## Quick Start (Local Setup)

**Prerequisites:** Node.js 20.19+ (22.12+ recommended for the client), npm, and a running MongoDB
instance (local `mongod` or a connection string you control).

```bash
# 1. Configure the backend
cp server/.env.example server/.env
#    then edit server/.env:
#      MONGO_URI=mongodb://127.0.0.1:27017/proofchain
#      JWT_SECRET=<32+ random characters>
#      HMAC_SECRET=<32+ random characters>
#      CLIENT_ORIGIN=http://localhost:5173
#      ENABLE_TAMPER_DEMO=true

# 2. Install dependencies
cd server && npm install
cd ../client && npm install

# 3. Seed demo users and shipments (idempotent; pass --reset to rebuild demo POs)
cd ../server && node src/scripts/seedDemo.js

# 4. Run both apps
cd server && npm run dev     # API on http://localhost:8000
cd client && npm run dev     # SPA on http://localhost:5173
```

The Vite dev server proxies same-origin `/api` calls to `http://localhost:8000`, so session cookies
stay first-party and the `Origin` header keeps matching the server's CSRF check. The seeder reads the
same `.env`, refuses to run with invalid configuration, preserves existing healthy chains, and prints
each shipment's public verify token.

---

## Testing & Verification

```bash
# Backend: 11 Jest suites, 125 tests, run serially against an in-memory MongoDB
cd server && npm test

# Frontend: production build
cd client && npm run build
```

The backend suite uses `mongodb-memory-server`, so it needs no local database; `--runInBand` keeps
the shared in-memory instance deterministic.

---

## API Reference

Base path `/api`. All routes are JSON (except binary evidence downloads and PDF reports); unsafe
methods require the `x-csrf-token` header and a matching `Origin`.

| Route group | Access | Endpoints |
| --- | --- | --- |
| `/api/health` | public | `GET /` — service status and timestamp |
| `/api/auth` | mixed | `GET /csrf-token`, `POST /register`, `POST /login`, `POST /logout`, `GET /me` |
| `/api/users` | procurement, admin | `GET /?role=supplier` — minimal supplier directory |
| `/api/shipments` | authenticated | `POST /` (procurement, admin), `GET /`, `GET /:id`, `PATCH /:id/supplier-claim` (supplier, admin), `POST /:id/receive` (warehouse, admin), `GET /:id/timeline`, `GET /:id/verify`, `GET /:id/receipt`, `GET /:id/report.pdf`, `POST /:id/evidence`, `GET /:id/evidence`, `POST /:id/tamper` & `POST /:id/restore` (admin + `ENABLE_TAMPER_DEMO=true`; `/demo-tamper` & `/demo-restore` aliases) |
| `/api/evidence` | authenticated | `GET /:id/download`, `GET /:id/file` — serves MongoDB `Buffer` bytes (with legacy disk fallback) |
| `/api/disputes` | authenticated | `GET /`, `GET /:id`, `POST /:id/comments`, `PATCH /:id/status` (procurement, admin; requires `resolutionOutcome` & `resolutionAmount` when resolving) |
| `/api/verify/:token` | public | `GET /` — recomputes the chain and HMAC signature; returns non-sensitive summary fields only |
| `/api/public` | public | `GET /sample-proof` — `{ token, poNumber }` of a seeded demo shipment for `/verify` |

---

## AI Development Experience (Code0)

ProofChain was built using the **Code0 VS Code extension** as a coding assistant across four core
engineering activities, with every output independently verified and refined:

### 1. SHA-256 Hash-Chain & HMAC Head-Signing Engine (`canonicalJson.js`, `auditChain.service.js`)
- **What I asked Code0 to do:** Scaffold deterministic JSON canonicalization, SHA-256 audit event
  chaining (`GENESIS` → `prevHash` → `hash`), chain verification (`verifyChain`), and HMAC-SHA256
  signing of `{ shipmentId, lastEventSeq, chainHead }`.
- **What I independently verified:** Ran the `auditChain.test.js` and `resolutionAndSignature.test.js`
  suites, tested payload mutation to confirm `verifyChain` pins `HASH_MISMATCH` to the exact tampered
  `seq` (alongside `SEQ_GAP`, `PREV_HASH_MISMATCH`, and `CHAIN_HEAD_MISMATCH`), and reviewed serialization
  and key-handling logic for subtle drift.
- **The outcome:** **Kept** the `(shipment, seq)` unique-index retry loop (up to 3 attempts in
  `appendEvent`), `digestFields` payload layout, and fail-closed verification codes. **Changed**
  `canonicalJson.js` normalization (omitting `undefined` while keeping `null`, normalizing `-0` to `0`,
  serializing `Date` values via `toISOString()`, and NFC-normalizing strings sorted by UTF-16 code unit)
  and separated `HMAC_SECRET` from `JWT_SECRET` (with fallback only when unset). **Rejected** including
  volatile database fields (`_id`, `__v`) in event digests or exposing any route that mutates persisted
  `AuditEvent` records.

### 2. Zod Validation Schemas & RBAC / Security Supertest Suites (`shipment.validator.js`, `dispute.validator.js`, `shipment.test.js`, `evidenceAndVerify.test.js`)
- **What I asked Code0 to do:** Generate strict Zod schemas for shipment creation, supplier dispatch
  declarations, warehouse receipts, and dispute resolution, plus Supertest + `mongodb-memory-server`
  integration tests covering role-based access rules, CSRF checks, and upload validation.
- **What I independently verified:** Re-ran all 11 Jest suites (125 tests) to verify `403` role rejections
  and `404` cross-supplier non-disclosure, checked `.superRefine` cross-field guards (`damagedQty >
  receivedQty` rejection, required `resolutionOutcome` and `resolutionAmount` on `resolved` disputes), and
  audited protected routes for authorization gaps.
- **The outcome:** **Kept** the Zod `.superRefine` business-rule checks, double-submit CSRF middleware,
  `404` non-disclosure for out-of-scope suppliers, and magic-byte upload inspection (`assertAllowedFileType`).
  **Changed** `updateDisputeStatusSchema` and `DisputeRoom.jsx` from legacy `resolvedAmountCents` handling
  to require `resolutionOutcome` and `resolutionAmount` (`>= 0`), restricted `/tamper` and `/restore`
  endpoints and controls to `admin` only (`requireRole('admin')`), and split dashboard exposure KPIs into
  Open (`disputed`) vs. Resolved (`resolved`) totals. **Rejected** trusting client `mimetype` headers on
  uploads and rejected letting `procurement` users invoke tamper-demo endpoints.

### 3. Multi-PO Demo Seeder & Tamper/Restore Chain Debugging (`seedDemo.js`, `ChainTimeline.jsx`)
- **What I asked Code0 to do:** Build an idempotent five-PO demo seeder (`PO-2026-1001` through
  `PO-2026-1005`) with deterministic PNG evidence (`demoEvidence.js`), plus `/tamper` and `/restore`
  workflow controls so reviewers can test hash-chain verification live.
- **What I independently verified:** Re-ran `seedDemo.js` twice against an already-seeded database and
  verified `verifyShipmentChain` across all five POs—reproducing and diagnosing a `chain verification failed
  for PO-2026-1003` error, an out-of-order supplier `claimed` timestamp preceding shipment creation, and
  the broken event sequence badge (`Broken at #7 · HASH_MISMATCH`) during tamper simulation on `PO-2026-1003`.
- **The outcome:** **Kept** the five staggered-timestamp PO scenarios, deterministic PNG generator
  (`demoEvidence.js`), and the `ENABLE_TAMPER_DEMO === 'true'` environment guard. **Changed** `seedDemo.js`
  to add `--reset` CLI support and automatically rebuild stale or broken demo POs cleanly through normal
  chain helpers while keeping seeded `User` accounts intact, fixed `PO-2026-1003` timestamp ordering, and
  updated `ChainTimeline.jsx` to auto-verify on load and display `"The signed head matches the original
  record; event #<N> no longer does."` when `valid === false`. **Rejected** Code0's initial in-place chain
  patching helper that broke existing SHA-256 `prevHash`/`hash` linkage on re-seed.

### 4. MongoDB Binary Evidence Storage & Dashboard Clarity (`Evidence.js`, `evidence.service.js`, `Dashboard.jsx`, `ShipmentDetail.jsx`, `base.css`)
- **What I asked Code0 to do:** Configure Vercel `/api/*` proxy rewrites to Render, populate real
  supplier names in the dashboard, add loading skeletons and drag-and-drop evidence previews, and move
  Multer `memoryStorage()` uploads and seeded PNGs off ephemeral local disk into MongoDB `Buffer` storage.
- **What I independently verified:** Tested evidence upload/download round-trips and legacy fallback
  behavior against `MongoMemoryServer`, audited `Evidence.toJSON` and default `.select()` projections to
  ensure binary buffers stay excluded from list payloads, and verified live `1280x800` screenshots in a
  browser (`img.complete && img.naturalWidth > 0`, real supplier names, `"—"` for non-disputed *Days open*,
  and full-width dispute callout spacing).
- **The outcome:** **Kept** Multer `memoryStorage()` (5 MB limit), `Evidence.data` (`select: false`), legacy
  `storagePath` read fallback, dashboard skeletons with the 3-second cold-start banner, and
  `URL.createObjectURL` cleanup in `EvidenceManager.jsx`. **Changed** `GET /api/shipments` serialization to
  expose `supplierId` and `supplierName` alongside raw `supplier` ID for role scoping, explicitly stripped
  `data` and `storagePath` in `Evidence.toJSON`, and added `max-width: none` to `.dispute-summary` in
  `base.css` (overriding a global `70ch` paragraph rule clipping the banner). **Rejected** storing uploaded
  or seeded evidence files on ephemeral container disk in production.

---

## Known Limitations

This is a focused demo, not a hardened multi-tenant product. The known gaps:

1. **Single receipt per PO.** Partial or multiple deliveries against a single purchase order are not
   yet supported; each PO accepts one warehouse receipt.
2. **Free-tier cold starts on Render.** The backend spins down after inactivity, so the first request
   after a quiet period takes **~30–50 seconds** to wake up (the dashboard surfaces a calm status
   banner after 3 seconds). Uploaded and seeded evidence files (up to 5 MB via Multer
   `memoryStorage`) are stored as binary `Buffer`s directly in MongoDB so they survive restarts.
3. **Single buyer organization scope.** Shipments are scoped per **supplier account**, while
   procurement, warehouse, and admin users share **one buyer organization** (no multi-tenant
   workspaces yet).
4. **Demo tamper endpoint enabled on preview.** `ENABLE_TAMPER_DEMO=true` is enabled for **admin**
   users on the live preview so reviewers can test hash-chain tamper detection; it defaults to
   `false` in production and should stay disabled for real deployments.
