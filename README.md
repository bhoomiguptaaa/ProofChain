# ProofChain

![CI](https://github.com/bhoomiguptaaa/ProofChain/actions/workflows/ci.yml/badge.svg)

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
| **Hash-Chained Evidence Timeline** | Ordered events (`#seq`, type, actor role, timestamp, `prevHash`, `hash`, `fileHash`) with a live **Verify Chain** button that recomputes the chain and compares it to the cached head. |
| **Evidence with hashed bytes** | JPEG/PNG/WebP/PDF uploads are sniffed by magic bytes, capped at 5 MB, SHA-256 hashed, and bound to an `EVIDENCE_UPLOADED` chain event. |
| **Dispute Collaboration Room + PDF Report** | Comment thread and status workflow (`open`, `supplier_responded`, `under_review`, `escalated`, `resolved`) — both recorded on the chain. Download a discrepancy report as `proofchain-<po>-report.pdf`. |
| **Public Proof Verifier** | `/verify` and `/verify/:token` need no session: paste a token and get a green *Chain valid* or red *Integrity compromised* card with PO number, status, event count, head hash and verification time. No prices, suppliers, comments or evidence are exposed. |
| **Three-way reconciliation hero** | The shipment page leads with **Ordered → Declared → Received**, so the supplier's declaration, the warehouse's count and the PO quantity are compared side by side with a plain-language callout pill. |
| **Signed chain heads & JSON receipt** | Each shipment's head is sealed with an **HMAC-SHA256** signature the server can re-check, and the proof can be downloaded as a signed JSON receipt alongside the PDF report. |
| **Structured supplier claims** | `PATCH /shipments/:id/supplier-claim` records a supplier's own per-SKU declaration as `SUPPLIER_CLAIM_RECORDED` instead of overwriting the warehouse's counts. |
| **Tamper demo controls** | An **admin** can break or repair a single event without recomputing its hash, then watch **Verify Chain** flip between *valid* and `Broken at #n · HASH_MISMATCH`. Disabled unless `ENABLE_TAMPER_DEMO=true`. |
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

## Demo Workflow

The seeder creates five realistic shipments across three suppliers (`Apex Logistics`,
`Meridian Freight`, and `Nordic ColdChain`), including `PO-2026-1002` (clean receipt),
`PO-2026-1003` (300 ordered, 300 supplier-declared, 280 received / 5 damaged = `$375.00`
exposure), `PO-2026-1001` (500 valves with 460 received / 10 damaged = `$500.00` exposure),
`PO-2026-1004` (resolved with a `$100.00` credit note), and `PO-2026-1005` (awaiting receipt).

1. **Procurement** logs in, reviews exposure and active disputes on `/dashboard`, and opens a
   shipment such as `PO-2026-1003` to inspect line items, reconciliation totals, and download the
   PDF discrepancy report or signed JSON receipt.
2. **Warehouse** records what arrived on a `po_created` PO: submitting quantities appends
   `RECEIPT_RECORDED` and, if any units are missing or damaged, automatically appends
   `DISCREPANCY_DETECTED` + `DISPUTE_OPENED`.
3. **Supplier, procurement, and admin** collaborate in the Dispute Room thread and advance status
   (`under_review`, `escalated`, or `resolved` with an outcome and settled dollar amount), each
   appended to the shipment's hash chain.
4. **Anyone, signed out,** opens [`/verify`](https://proof-chain-mu.vercel.app/verify) (or clicks
   **Try a sample proof** / pastes a shipment's proof token) to recompute the hash chain and verify
   the HMAC-SHA256 head signature without an account.

---

## Product Walkthrough

Captured from the live deployment (`https://proof-chain-mu.vercel.app`):

**1. Shipments dashboard — real supplier names, exposure breakdown, and compact reconciliation alert**

![ProofChain dashboard showing KPI exposure cards, supplier exposure chart with real supplier names, compact reconciliation alert, and shipments table](./docs/assets/dashboard.png)

**2. Three-way reconciliation & tamper detection (`PO-2026-1003`)**

![Animated walkthrough on PO-2026-1003 showing the 300 ordered vs 300 declared vs 280 received mismatch card, auto-verified green Chain valid badge, Simulate Tamper breaking event #7 with HASH_MISMATCH, and Restore Chain repairing the chain](./docs/assets/reconciliation-and-tamper.gif)

**3. Evidence thumbnails, dispute summary, and status stepper (`PO-2026-1003`)**

![PO-2026-1003 detail view showing the three-way mismatch hero, SHA-256 hashed evidence thumbnail and drag-and-drop uploader, full-width dispute summary callout, and dispute stepper](./docs/assets/dispute-evidence.png)

**4. Public proof verifier — signed out, zero sensitive data exposed**

![Public proof verifier showing Chain valid and HMAC-SHA256 Signature Valid verdicts for a shipment token](./docs/assets/public-verify.png)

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
| `/api/public` | public | `GET /sample-proof` — `{ token, poNumber }` of a seeded shipment, for the landing page |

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
