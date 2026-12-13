# ProofChain

![CI](https://github.com/bhoomiguptaaa/ProofChain/actions/workflows/ci.yml/badge.svg)

## Live Demo

**<https://proof-chain-mu.vercel.app>**

The API runs on Render's free tier, which spins down when it is idle, so the **first request after a
quiet period can take ~30–50 seconds** while the instance wakes up. If a page looks empty on first
load, give it a moment and refresh.

Nothing needs to be typed: the sign-in page at [`/login`](https://proof-chain-mu.vercel.app/login)
has **1-click demo login buttons** for each of the four seeded roles.

### Demo Credentials

All seeded accounts share the password **`DemoPassword123!`**.

| Email | Role | What it can do |
| --- | --- | --- |
| `procurement@proofchain.local` | procurement | Create purchase orders, resolve disputes, use the tamper demo |
| `warehouse@proofchain.local` | warehouse | Record receipts; shortages and damage auto-open a dispute |
| `supplier@proofchain.local` | supplier | See own shipments, declare dispatch quantities, comment on disputes |
| `admin@proofchain.local` | admin | Everything above, across all shipments |

## Overview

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

---

## Core Features

| Feature | What it does |
| --- | --- |
| **PO → Receive → Auto-Reconciliation → Auto-Dispute** | Procurement raises a PO; the warehouse records received and damaged quantities. Missing units, exposure in integer cents, and the `DISCREPANCY_DETECTED` → `DISPUTE_OPENED` events are produced by the server, not by a user. |
| **Hash-Chained Evidence Timeline** | Ordered events (`#seq`, type, actor role, timestamp, `prevHash`, `hash`, `fileHash`) with a live **Verify Chain** button that recomputes the chain and compares it to the cached head. |
| **Evidence with hashed bytes** | JPEG/PNG/WebP/PDF uploads are sniffed by magic bytes, capped at 5 MB, SHA-256 hashed, and bound to an `EVIDENCE_UPLOADED` chain event. |
| **Dispute Collaboration Room + PDF Report** | Comment thread and status workflow (`open`, `supplier_responded`, `under_review`, `escalated`, `resolved`) — both recorded on the chain. Download a discrepancy report as `proofchain-<po>-report.pdf`. |
| **Public Proof Verifier** | `/verify` and `/verify/:token` need no session: paste a token and get a green *Chain valid* or red *Integrity compromised* card with PO number, status, event count, head hash and verification time. No prices, suppliers, comments or evidence are exposed. |
| **Three-way reconciliation hero** | The shipment page leads with **Ordered → Declared → Received**, so the supplier's declaration, the warehouse's count and the PO quantity are compared side by side with a plain-language callout pill. |
| **Signed chain heads & JSON receipt** | Each shipment's head is sealed with an **HMAC-SHA256** signature the server can re-check, and the proof can be downloaded as a signed JSON receipt alongside the PDF report. |
| **Structured supplier claims** | `PATCH /shipments/:id/supplier-claim` records a supplier's own per-SKU declaration as `SUPPLIER_CLAIM_RECORDED` instead of overwriting the warehouse's counts. |
| **Tamper demo controls** | Admin/procurement can break or repair a single event without recomputing its hash, then watch **Verify Chain** flip between *valid* and `Broken at #n · HASH_MISMATCH`. |
| **1-click demo login** | The sign-in page can drop you straight into any of the four seeded roles; no credentials to type while demoing. |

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
| Uploads & files | Multer `2.5.0` (memory storage), PDFKit `0.15.2` |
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
- **Magic-byte file inspection.** The declared MIME type is never trusted: uploads are accepted only
  if their leading bytes are JPEG, PNG, WebP or PDF, capped at 5 MB, hashed with SHA-256, and the
  stored filename is generated server-side.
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
#      CLIENT_ORIGIN=http://localhost:5173

# 2. Install dependencies
cd server && npm install
cd ../client && npm install

# 3. Seed demo users and shipments (idempotent)
cd ../server && node src/scripts/seedDemo.js

# 4. Run both apps
cd server && npm run dev     # API on http://localhost:8000
cd client && npm run dev     # SPA on http://localhost:5173
```

The Vite dev server proxies same-origin `/api` calls to `http://localhost:8000`, so session cookies
stay first-party and the `Origin` header keeps matching the server's CSRF check. The seeder reads the
same `.env`, refuses to run with invalid configuration, never rewrites an existing chain, and prints
each shipment's public verify token.

---

## Demo Accounts & Walkthrough

All four seeded accounts share the password **`DemoPassword123!`**.

| Email | Role | Name |
| --- | --- | --- |
| `procurement@proofchain.local` | procurement | Priya Procurement |
| `warehouse@proofchain.local` | warehouse | Vikram Warehouse |
| `supplier@proofchain.local` | supplier | Apex Logistics Supplier |
| `admin@proofchain.local` | admin | Site Admin |

The seed creates `PO-2026-1002` (clean receipt) and `PO-2026-1001`: 500 gate valves at `$10.00`,
of which **460 received**, **10 damaged**, **40 missing** — `(40 + 10) × $10.00` snapshots
**`$500.00`** of financial exposure.

1. **Procurement** logs in, opens `/shipments` → `PO-2026-1001`, and sees the PO with a Disputed
   badge, the 500 / 460 / 10 / 40 / `$500.00` line items, and the download link for the PDF report.
2. **Warehouse** logs in and reviews the receipt. On a fresh PO the *Record receipt* panel appears
   with received quantities pre-filled from the PO and a live missing/exposure preview; submitting it
   records `RECEIPT_RECORDED` and, if anything is short or damaged, `DISCREPANCY_DETECTED` +
   `DISPUTE_OPENED` and opens the dispute automatically.
3. **Supplier or procurement** opens the dispute room: the supplier's seeded reply about the crushed
   pallets is in the thread, comments can be added, and procurement/admin can move the status
   (`under_review` → `resolved`), each action landing on the chain. **Verify Chain** should report
   *Chain valid* with the head hash.
4. **Anyone, signed out,** opens the Public proof link from the shipment header (or `/verify` and
   pastes the token printed by the seeder) and gets the green confirmation card — or a red
   *Integrity compromised* with `firstBrokenSeq` and reason if an event was tampered with.

---

## Walkthrough & Screenshots

All screenshots below were captured from the seeded demo data (`PO-2026-1001`).

**1. Dashboard — open exposure and active disputes at a glance**

![ProofChain dashboard listing shipments, open exposure by supplier and a reconciliation alert](./docs/assets/dashboard.png)

**2. Three-way reconciliation — ordered vs. supplier-declared vs. warehouse-received**

![Three-way reconciliation card showing 500 ordered, 470 declared and 460 received with $500.00 exposure](./docs/assets/reconciliation.png)

**3. Tamper detection — one rewritten event breaks the chain at an exact sequence number**

![Timeline with a red Integrity compromised banner reporting first broken event 7 with reason HASH_MISMATCH](./docs/assets/tamper-broken.png)

**4. Evidence hashing and the dispute room**

![Evidence card with a SHA-256 hashed upload above the dispute room status workflow](./docs/assets/dispute-evidence.png)

**5. Public proof verifier — signed out, no account, no sensitive data**

![Public verify page showing Chain valid with PO number, status, event count, head hash and signature verdict](./docs/assets/public-verify.png)

---

## Testing & Verification

```bash
# Backend: 10 Jest suites, 116 tests, run serially against an in-memory MongoDB
cd server && npm test

# Frontend: production build
cd client && npm run build
```

The backend suite uses `mongodb-memory-server`, so it needs no local database; `--runInBand` keeps
the shared in-memory instance deterministic.

---

## API Overview

Base path `/api`. All routes are JSON; unsafe methods require the CSRF header and a matching origin.

| Route group | Access | Endpoints |
| --- | --- | --- |
| `/api/health` | public | `GET /` — service status and timestamp |
| `/api/auth` | mixed | `GET /csrf-token`, `POST /register`, `POST /login`, `POST /logout`, `GET /me` |
| `/api/users` | procurement, admin | `GET /?role=supplier` — minimal supplier directory |
| `/api/shipments` | authenticated | `POST /`, `GET /`, `POST /:id/receive`, `GET /:id`, `GET /:id/timeline`, `GET /:id/verify`, `GET /:id/report.pdf`, `POST /:id/evidence`, `GET /:id/evidence` |
| `/api/evidence` | authenticated | `GET /:id/download` |
| `/api/disputes` | authenticated | `GET /`, `GET /:id`, `POST /:id/comments`, `PATCH /:id/status` (procurement, admin) |
| `/api/verify/:token` | public | `GET /` — recomputes the chain and returns only non-sensitive summary fields |

Writes are role-gated (`procurement`/`admin` create POs, `warehouse`/`admin` receive, all
participants comment, `procurement`/`admin` change dispute status) and suppliers see their own
shipments only.

---

## Limitations

This is a focused demo, not a hardened multi-tenant product. The known gaps:

- **Cold starts and ephemeral storage on free hosting.** The API runs on Render's free tier, which
  spins the service down after inactivity — the first request after a quiet period takes **~30–50
  seconds** to wake. Uploaded evidence files are also written to the instance's **ephemeral local
  disk**, so they do not survive a redeploy or a restart. A production deployment should mount
  persistent storage or move evidence to object storage (S3/R2) and hash the stored bytes.
- **Single-organization scope.** Shipments are scoped per **supplier account**, while procurement,
  warehouse and admin users all share **one buyer organization**. There are no separate tenant
  workspaces, per-tenant roles or cross-organization isolation yet.
- **Demo tamper endpoint.** `ENABLE_TAMPER_DEMO=true` is enabled on the live preview so reviewers can
  break and repair a single event and watch **Verify chain** flip between valid and
  `Broken at #n · HASH_MISMATCH`. It is **disabled by default in production** (`false`) — remove it,
  or keep the flag off, for any real deployment.
