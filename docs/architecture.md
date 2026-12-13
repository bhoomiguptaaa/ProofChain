# Architecture — ProofChain

Target design for ProofChain. This document specifies the shipment integrity service that
will be built on top of the existing Express + MongoDB + auth/CSRF skeleton; today the
runtime contains only that skeleton (`/api/health`, `/api/auth`) and the models below are
not yet implemented. Where a rule is a decision of this spec rather than existing code,
it is stated as a requirement.

## 1. Product Overview & Core Guarantee

ProofChain records the lifecycle of a purchase-order shipment — dispatch, delivery,
warehouse receipt, evidence, and disputes — so that the delivery record can later be
proven unaltered.

**Core guarantee:** every state change for a shipment is appended to a per-shipment
SHA-256 hash chain. Each event's digest covers the event's own fields *and* the previous
event's digest, so reordering, editing, inserting, or deleting any historical event
invalidates every later digest. `verifyChain(shipmentId)` recomputes the chain from
stored events and reports the first inconsistency, giving the platform tamper-evidence
over its own delivery history.

Honest limits — state these in the UI and in dispute reports:

- This is **not** a blockchain. There is no distributed consensus, no mining, and no
  external timestamp authority. Trust anchors are the application server clock, the
  MongoDB instance, and the `JWT_SECRET`-protected session identity.
- Hash chaining detects tampering after the fact; it does not prevent an attacker with
  full database write access from rewriting events **and** recomputing every later
  hash. Mitigations are operational (append-only collection permissions, database
  backups, periodic chain-head checkpoints), not cryptographic.
- Evidence files are hashed at upload, which binds the stored bytes to the event that
  references them; it does not prove the photo was taken at the claimed time or place.

Stack the design assumes (already in the skeleton): Express 4, Mongoose 9 / MongoDB,
Zod 4 validation, JWT in an HttpOnly `proofchain_session` cookie (HS256, 2 h), CSRF via
`proofchain_csrf` cookie + `x-csrf-token` header, and the `/api` route prefix.

## 2. Roles & RBAC Matrix

| Capability | `procurement` | `warehouse` | `supplier` | `admin` | Public |
| --- | --- | --- | --- | --- | --- |
| Register / log in / log out | yes | yes | yes | yes (seeded) | register + login |
| Create shipment from a PO | yes | — | — | yes | — |
| List / read shipments | own (created) | own (assigned) | own (supplier) | all | — |
| Record dispatch | — | — | own shipments | yes | — |
| Record receipt + reconciliation | — | assigned shipments | — | yes | — |
| Upload evidence | — | receipt evidence | own shipments | yes | — |
| Download evidence | own shipments | own shipments | own shipments | all | — |
| Verify hash chain | own shipments | own shipments | own shipments | all | via `verifyToken` |
| Open a dispute manually | own shipments | — | — | yes | — |
| Comment on a dispute | own shipments | own shipments | own shipments | all | — |
| Change dispute status | — | — | — | yes | — |
| Download shipment PDF report | own shipments | own shipments | own shipments | all | — |
| Manage users / roles | — | — | — | yes | — |

- Role comes from the token (`req.user.role`, resolved from `proofchain_session`), never
  from a request body or query parameter.
- The existing `User` model enumerates `['user', 'admin']`. This spec replaces that
  enum with `['procurement', 'warehouse', 'supplier', 'admin']`; a migration must map
  existing `user` documents to a real role before the shipment routes ship.
- The public verifier is unauthenticated and reachable only with an unguessable
  `verifyToken`; it exposes a redacted summary, never user identities or file contents.

## 3. Data Models

All documents use `timestamps: true` unless noted. Money is stored as integer minor
units (`*Cents`); no floating point. Quantities are integers, minimum 0.

### User

| Field | Type | Rules |
| --- | --- | --- |
| `name` | String | required, trimmed, 2–100 |
| `email` | String | required, unique, lowercased, trimmed |
| `passwordHash` | String | required, `select: false`, bcrypt cost 12 |
| `role` | String | enum `procurement`, `warehouse`, `supplier`, `admin`; default `procurement` for self-registration |
| `organisation` | String | optional, ≤120; supplier/warehouse company name |
| `lastLoginAt` | Date | default `null` |
| `createdAt` / `updatedAt` | Date | timestamps |

Indexes: `{ email: 1 }` unique. `toJSON` must keep stripping `passwordHash` and `__v`.

### Shipment

| Field | Type | Rules |
| --- | --- | --- |
| `reference` | String | required, unique, uppercase `PC-<year>-<sequence>`, e.g. `PC-2026-000123` |
| `poNumber` | String | required, trimmed, ≤64, indexed |
| `supplier` | ObjectId → User | required, must have role `supplier` |
| `procurement` | ObjectId → User | required, must have role `procurement` or `admin` |
| `warehouse` | ObjectId → User | default `null`; required before `/receive` |
| `orderedQty` | Number | required, integer, min 0 |
| `receivedQty` | Number | default 0, integer, min 0 |
| `damagedQty` | Number | default 0, integer, min 0, ≤ `receivedQty` |
| `unitPriceCents` | Number | required, integer, min 0 |
| `currency` | String | required, 3-letter uppercase ISO 4217, default `USD` |
| `status` | String | enum `draft`, `in_transit`, `delivered`, `received`, `discrepancy`, `closed`; default `draft` |
| `chainHead` | String | 64-hex digest of the latest event; recomputed and compared on verify |
| `lastEventSeq` | Number | default 0; monotonic sequence allocator for the chain |
| `verifyToken` | String | unique, sparse, 32 random bytes hex; minted on delivery |
| `receivedAt` | Date | default `null` |
| `closedAt` | Date | default `null` |
| `createdAt` / `updatedAt` | Date | timestamps |

Derived, never stored as input: `missingQty = max(orderedQty - receivedQty, 0)`.

Indexes: `{ reference: 1 }` unique; `{ verifyToken: 1 }` unique sparse;
`{ supplier: 1, createdAt: -1 }`; `{ procurement: 1, createdAt: -1 }`;
`{ warehouse: 1, status: 1 }`; `{ status: 1, createdAt: -1 }`.

### AuditEvent (append-only)

| Field | Type | Rules |
| --- | --- | --- |
| `shipment` | ObjectId → Shipment | required, indexed |
| `seq` | Number | required, integer, ≥1, contiguous per shipment |
| `eventType` | String | enum `SHIPMENT_CREATED`, `SHIPMENT_DISPATCHED`, `SHIPMENT_DELIVERED`, `RECEIPT_RECORDED`, `DISCREPANCY_DETECTED`, `DISPUTE_OPENED`, `DISPUTE_STATUS_CHANGED`, `DISPUTE_COMMENTED`, `EVIDENCE_ATTACHED`, `SHIPMENT_CLOSED` |
| `actor` | ObjectId → User | `null` only for system-generated events |
| `actorRole` | String | role held at the time: `procurement`, `warehouse`, `supplier`, `admin`, or `null` for system events |
| `payload` | Mixed | per-type validated object (see below) |
| `fileHash` | String | 64-hex SHA-256 of a referenced evidence file, or `null` |
| `timestamp` | Date | frozen at creation; serialised as ISO-8601 UTC with milliseconds |
| `prevHash` | String | 64-hex digest of `seq - 1`, or the literal `GENESIS` when `seq === 1` |
| `hash` | String | 64-hex SHA-256 digest of this event, defined in §4 |

Indexes: `{ shipment: 1, seq: 1 }` **unique**; `{ shipment: 1, timestamp: 1 }`;
`{ hash: 1 }`. No `updatedAt`: documents are inserted once and never modified.

Payload shapes: `RECEIPT_RECORDED` → `{ orderedQty, receivedQty, damagedQty, missingQty, note }`;
`DISCREPANCY_DETECTED` → `{ missingQty, damagedQty, financialExposureCents, currency }`;
`DISPUTE_OPENED` → `{ disputeId, reason }`; `DISPUTE_STATUS_CHANGED` →
`{ from, to }`; `EVIDENCE_ATTACHED` → `{ evidenceId, sha256, mimeType, sizeBytes }`.

### Evidence

| Field | Type | Rules |
| --- | --- | --- |
| `shipment` | ObjectId → Shipment | required |
| `uploader` | ObjectId → User | required |
| `kind` | String | enum `pickup_photo`, `delivery_photo`, `damage_photo`, `packing_list`, `invoice`, `other` |
| `originalName` | String | sanitised (no path separators or control chars), ≤200 |
| `mimeType` | String | enum `image/jpeg`, `image/png`, `image/webp`, `application/pdf` |
| `sizeBytes` | Number | integer, 1 … 5 242 880 |
| `sha256` | String | 64-hex lowercase, computed over the stored bytes |
| `storageKey` | String | opaque path outside the web root |
| `createdAt` | Date | creation time only |

Indexes: `{ shipment: 1, createdAt: 1 }`; `{ sha256: 1 }` (duplicate detection).

### Dispute

| Field | Type | Rules |
| --- | --- | --- |
| `shipment` | ObjectId → Shipment | required |
| `openedBy` | ObjectId → User | `null` when opened by the reconciliation rule |
| `reason` | String | enum `SHORT_SHIPMENT`, `DAMAGE`, `QUANTITY_MISMATCH`, `DOCUMENTATION`, `OTHER` |
| `status` | String | enum `open`, `under_review`, `awaiting_supplier`, `resolved`, `rejected`, `closed`; default `open` |
| `orderedQty` / `receivedQty` / `missingQty` / `damagedQty` | Number | snapshot at open time |
| `financialExposureCents` | Number | integer ≥0 |
| `currency` | String | 3-letter uppercase |
| `resolutionNote` | String | ≤2000, default `''` |
| `comments` | Array | `{ author, body (≤2000), createdAt }`, append-only |
| `openedAt` | Date | required |
| `timestamps` | Date | `createdAt` / `updatedAt` |

Indexes: `{ shipment: 1, status: 1 }`; unique partial `{ shipment: 1 }` with
`status: { $in: ['open', 'under_review', 'awaiting_supplier'] }` so a shipment cannot
have two active disputes.

## 4. Hash-Chain Specification

### Canonical serialization

Digests must be reproducible byte-for-byte, so serialization is fixed:

1. Build a plain object with exactly the fields in the digest table below.
2. Recursively sort object keys ascending by UTF-16 code unit, at every depth.
3. Arrays keep their original order; `undefined` members are omitted; `null` is kept.
4. `JSON.stringify` with no extra whitespace; UTF-8 encoding.
5. Strings are NFC-normalised; trailing whitespace already trimmed by Zod.
6. Timestamps are `Date.prototype.toISOString()` — UTC, milliseconds, e.g.
   `2026-12-13T09:41:07.512Z`.
7. Numbers are integers within `Number.MAX_SAFE_INTEGER`; no `NaN`, `Infinity`, or `-0`.

### Digest fields

`hash = sha256hex(canonicalize({ shipment, seq, eventType, actor, actorRole, fileHash, payload, timestamp, prevHash }))`

| Field | Encoding |
| --- | --- |
| `shipment` | 24-hex ObjectId string |
| `seq` | integer ≥1 |
| `eventType` | enum string from §3 |
| `actor` | 24-hex ObjectId string, or `null` for system events |
| `actorRole` | role string, or `null` for system events |
| `fileHash` | 64-hex digest, or `null` when the event references no file |
| `payload` | canonicalised payload object for the type |
| `timestamp` | ISO-8601 UTC string of the frozen `timestamp` |
| `prevHash` | 64-hex previous digest, or `GENESIS` for `seq: 1` |

`prevHash` is *inside* the digest, which is what bonds the chain: changing any earlier
event changes its `hash`, which no longer matches the next event's `prevHash`.

### Appending an event

`appendEvent({ shipmentId, eventType, actorId, actorRole, payload, fileHash })`:

1. Read the highest existing event for the shipment (`findOne().sort({ seq: -1 })`).
2. `seq = last.seq + 1` (or `1` for a new chain); `prevHash = last.hash` (or `GENESIS`).
3. Freeze `timestamp = new Date()`, read it back as `toISOString()`, and compute the
   digest over that exact value.
4. Insert the `AuditEvent`. If the unique `{ shipment: 1, seq: 1 }` index rejects the
   insert because a concurrent append took the slot, re-read and retry (bounded).

No multi-document transaction is used, so the chain works on a standalone MongoDB and
on `MongoMemoryServer`. The unique index, not a transaction, is what prevents forking.
When the `Shipment` model lands, the same call also updates its `chainHead` and
`lastEventSeq` in the same code path.

### `verifyChain(shipmentId)`

```
verifyChain(shipmentId) -> { valid, totalEvents, firstBrokenSeq, reason }
```

1. Load its events sorted by `seq` ascending. (A missing-shipment check returns
   `SHIPMENT_NOT_FOUND` once the `Shipment` model exists.)
3. If empty → `{ valid: false, totalEvents: 0, firstBrokenSeq: null, reason: 'NO_EVENTS' }`.
4. Walk the events with `expectedSeq = 1`, `prevHash = 'GENESIS'`:
   - `event.seq !== expectedSeq` → break with `reason: 'SEQ_GAP'`, `firstBrokenSeq: expectedSeq`.
   - `event.prevHash !== prevHash` → `reason: 'PREV_HASH_MISMATCH'`, `firstBrokenSeq: event.seq`.
   - recomputed digest ≠ `event.hash` → `reason: 'HASH_MISMATCH'`, `firstBrokenSeq: event.seq`.
   - otherwise continue with `prevHash = event.hash`, `expectedSeq += 1`.
5. After the walk, if the last `hash` ≠ shipment's `chainHead` → `reason: 'CHAIN_HEAD_MISMATCH'`, `firstBrokenSeq: null`.
6. Return `{ valid: true, totalEvents: <count>, firstBrokenSeq: null, reason: null, headHash: <last hash> }`.

The function is read-only, never repairs anything, and is reused by `GET
/api/shipments/:id/verify`, the PDF report, and the public verifier. Unit tests must
cover: intact chain, edited payload, deleted middle event, reordered events, tampered
`chainHead`, and a shipment with no events.

## 5. Reconciliation & Auto-Dispute Rule

`POST /api/shipments/:id/receive` is the single reconciliation point. The caller supplies
`receivedQty`, `damagedQty`, optional `note` (≤1000), and optional `evidenceIds`.

Validation (Zod): `receivedQty` integer ≥0; `damagedQty` integer ≥0 and
`damagedQty ≤ receivedQty`; the shipment must be in `delivered` status, otherwise
`409 SHIPMENT_NOT_RECEIVABLE`. Over-delivery (`receivedQty > orderedQty`) is accepted and
recorded; it never produces a negative exposure.

Derived quantities:

```
missingQty            = max(orderedQty - receivedQty, 0)
damagedQty            = as reported
effectiveQty          = receivedQty - damagedQty
financialExposureCents = (missingQty + damagedQty) * unitPriceCents
```

Within one transaction:

1. Persist `receivedQty`, `damagedQty`, `receivedAt`, and an `EVIDENCE_ATTACHED` event
   per supplied evidence id.
2. Append `RECEIPT_RECORDED` with the reconciliation payload.
3. If `missingQty > 0` **or** `damagedQty > 0`:
   - append `DISCREPANCY_DETECTED` with the exposure figures;
   - create the `Dispute` (`openedBy: null`, reason `SHORT_SHIPMENT` when only quantity is
     short, `DAMAGE` when `damagedQty > 0`, `QUANTITY_MISMATCH` when both), snapshotting
     the four quantities, exposure, and currency;
   - append `DISPUTE_OPENED` with `{ disputeId, reason }`;
   - set shipment status to `discrepancy`.
   Otherwise set status to `received`.
4. Commit. The response is `201` with `{ shipment, dispute? }`.

A second `/receive` call returns `409 SHIPMENT_ALREADY_RECEIVED`; there is no partial or
editing path. Financial exposure is a computed integer in minor units and is never
recomputed later — the dispute snapshot is the record used in reports.

## 6. API Contract Table

All routes are under `/api`. Unsafe methods (`POST`, `PATCH`, `PUT`, `DELETE`) require the
`proofchain_csrf` cookie echoed in `x-csrf-token` plus a matching `Origin`; success bodies
key the resource by name (`{ shipment }`, `{ events }`, `{ dispute }`); errors are
`{ error: { code, message, details? } }`. Role gates use `requireAuth` followed by
`requireRole(...)`.

### Auth (existing skeleton)

| Method | Path | Access | Success | Purpose |
| --- | --- | --- | --- | --- |
| GET | `/auth/csrf-token` | public | `200 { csrfToken }` | issue double-submit token |
| POST | `/auth/register` | public | `201 { user }` | create account (role defaults to `procurement`) |
| POST | `/auth/login` | public | `200 { user }` | set `proofchain_session` + CSRF cookie |
| POST | `/auth/logout` | authenticated | `200 { message }` | clear session cookie (CSRF required) |
| GET | `/auth/me` | authenticated | `200 { user }` | current profile; `401` when signed out |

### Shipments & Reconciliation

| Method | Path | Access | Success | Purpose |
| --- | --- | --- | --- | --- |
| POST | `/shipments` | procurement, admin | `201 { shipment }` | create from PO; emits `SHIPMENT_CREATED` |
| GET | `/shipments` | all roles (scoped) | `200 { shipments, pagination }` | filter by `status`, `poNumber`, date range |
| GET | `/shipments/:id` | participants, admin | `200 { shipment }` | detail incl. derived `missingQty` |
| POST | `/shipments/:id/dispatch` | supplier (own), admin | `200 { shipment }` | `draft → in_transit`; `SHIPMENT_DISPATCHED` |
| POST | `/shipments/:id/deliver` | supplier (own), warehouse, admin | `200 { shipment }` | `in_transit → delivered`; mints `verifyToken` |
| POST | `/shipments/:id/receive` | warehouse (assigned), admin | `201 { shipment, dispute? }` | reconciliation per §5 |
| GET | `/shipments/:id/timeline` | participants, admin | `200 { events }` | ordered audit events with payloads |
| GET | `/shipments/:id/verify` | participants, admin | `200 { valid, totalEvents, firstBrokenSeq, reason }` | run `verifyChain` |
| POST | `/shipments/:id/close` | procurement, admin | `200 { shipment }` | `received → closed`; `SHIPMENT_CLOSED` |

### Evidence

| Method | Path | Access | Success | Purpose |
| --- | --- | --- | --- | --- |
| POST | `/shipments/:id/evidence` | supplier (own), warehouse (assigned), admin | `201 { evidence }` | `multipart/form-data`, field `file`, optional `kind`; hashes bytes, emits `EVIDENCE_ATTACHED` |
| GET | `/evidence/:id/download` | participants, admin | `200` binary stream | serves stored bytes with `Content-Disposition: attachment` |

### Disputes & Reports

| Method | Path | Access | Success | Purpose |
| --- | --- | --- | --- | --- |
| GET | `/disputes` | all roles (scoped) | `200 { disputes, pagination }` | filter by `status`, `shipment` |
| GET | `/disputes/:id` | participants, admin | `200 { dispute }` | detail incl. comments and shipment summary |
| POST | `/disputes/:id/comments` | participants, admin | `201 { dispute }` | append comment; emits `DISPUTE_COMMENTED` |
| PATCH | `/disputes/:id/status` | admin | `200 { dispute }` | allowed transitions below; emits `DISPUTE_STATUS_CHANGED` |
| GET | `/shipments/:id/report.pdf` | participants, admin | `200 application/pdf` | shipment, reconciliation, chain verification result, evidence checksums |

Dispute transitions: `open → under_review | awaiting_supplier | rejected`;
`under_review → awaiting_supplier | resolved | rejected`; `awaiting_supplier → under_review`;
`resolved → closed`; `rejected → closed`. Any other transition returns
`409 INVALID_STATUS_TRANSITION`.

### Public Verifier

| Method | Path | Access | Success | Purpose |
| --- | --- | --- | --- | --- |
| GET | `/verify/:token` | public (no session) | `200 { reference, status, chain, events }` | redacted proof: reference, dates, event types/timestamps, `{ valid, totalEvents, firstBrokenSeq, reason }` |

The verifier never returns user identities, notes, prices, or evidence downloads, and is
rate limited independently of the global limit.

## 7. Security & File Upload Rules

**Session and CSRF (existing skeleton, unchanged):**

- JWT signed HS256 with `JWT_SECRET` (≥32 chars), carrying only `sub` and `role`, valid
  2 h, delivered as the HttpOnly `proofchain_session` cookie (`SameSite=Lax`, `Secure`
  when `COOKIE_SECURE` is true) and never returned in a response body.
- CSRF: readable `proofchain_csrf` cookie compared in constant time against the
  `x-csrf-token` header on unsafe methods, plus an `Origin` check against
  `CLIENT_ORIGIN` — a mismatched origin is rejected even with a valid token.
- Identity and role always come from the verified token; a body-supplied `role`,
  `supplier`, `procurement`, or `warehouse` is stripped by Zod's default object mode.
- Every request body is parsed by a Zod schema; unknown keys are dropped, integers and
  enums are enforced, so quantities cannot arrive as floats or strings.
- Global limit 300 requests / 15 min on `/api`; auth endpoints 20 / 15 min. Helmet is
  mounted, `x-powered-by` disabled, JSON bodies capped at 100 kB.
- Central error handler returns `{ error: { code, message, details? } }` and never leaks
  stack traces or Mongo text in production.

**Ownership scoping:** every shipment query is filtered by the caller's role — supplier by
`supplier`, procurement by `procurement`, warehouse by `warehouse`. A record outside the
caller's scope returns `404`, not `403`, so existence is not disclosed. `admin` bypasses
the filter. Dispute and evidence access resolve the parent shipment first and apply the
same rule.

**Uploads:**

- Allowed MIME types: `image/jpeg`, `image/png`, `image/webp`, `application/pdf`. The
  server sniffs magic bytes rather than trusting the client `Content-Type`; anything else
  is rejected with `415 UNSUPPORTED_MEDIA_TYPE`.
- Maximum size 5 MB (5 242 880 bytes); the multipart parser limit is enforced before the
  buffer is read, and oversize uploads return `413 PAYLOAD_TOO_LARGE`.
- `sha256` is computed over the received bytes and stored with the evidence record; the
  digest is written into the `EVIDENCE_ATTACHED` audit event so the chain commits to the
  file content.
- Files are stored outside the web root under an opaque `storageKey` and are never served
  statically; downloads go through an authenticated, scoped handler that sets
  `Content-Disposition: attachment` and `X-Content-Type-Options: nosniff`.
- Original filenames are sanitised (strip path separators, control characters, and
  leading dots) and used only for the download header.
- SVG is deliberately excluded: it is executable in a browser context.

**Audit log:** `AuditEvent`, `Evidence`, and the dispute `comments` array are append-only.
No API route issues an `update` or `delete` against them, and the application's database
user should be granted insert/read (not update/delete) on the `auditevents` collection.
Chain verification recomputes every digest on read, so a stale cached `chainHead` cannot
mask tampering.
