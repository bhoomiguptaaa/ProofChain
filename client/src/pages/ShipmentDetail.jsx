import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  ArrowRight,
  ClipboardList,
  ExternalLink,
  FileJson,
  FileSignature,
  FileText,
  Link2,
  PackageCheck,
  TriangleAlert,
} from 'lucide-react';

import { useAuth } from '../app/AuthContext';
import { listDisputes } from '../api/disputes';
import { listEvidence } from '../api/evidence';
import {
  getReceiptUrl,
  getReportPdfUrl,
  getShipment,
  getTimeline,
  listSuppliers,
  recordSupplierClaim,
  verifyShipment,
} from '../api/shipments';
import ChainTimeline from '../components/shipment/ChainTimeline';
import DisputeRoom from '../components/shipment/DisputeRoom';
import EvidenceManager from '../components/shipment/EvidenceManager';
import ReceiptForm from '../components/shipment/ReceiptForm';
import StatusBadge from '../components/shipment/StatusBadge';
import {
  formatDateTime,
  formatMoney,
  lineExposureCents,
  truncateHash,
} from '../components/shipment/helpers';

/** Populated disputes carry an object; raw ones carry a plain id. */
function shipmentIdOf(value) {
  if (!value) {
    return null;
  }

  return String(typeof value === 'string' ? value : value._id || '');
}

function PageState({ title, children }) {
  return (
    <div className="page">
      <div className="container">
        <Link className="back-link" to="/dashboard">
          ← Back to shipments
        </Link>
        <div className="card state-card">
          <h1>{title}</h1>
          {children}
        </div>
      </div>
    </div>
  );
}

/**
 * Compact inline declaration form. It is a claim, not a receipt: the server
 * stores it beside the warehouse counts and appends SUPPLIER_CLAIM_RECORDED to
 * the chain, so "declared 470, received 460" stays a two-party record.
 */
function SupplierClaimForm({ shipment, onSaved }) {
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState(() =>
    Object.fromEntries(shipment.items.map((item) => [item.sku, String(item.orderedQty)]))
  );
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);

  function update(sku, value) {
    setValues((current) => ({ ...current, [sku]: value }));
  }

  async function handleSubmit(event) {
    event.preventDefault();
    setError(null);

    const items = [];

    for (const item of shipment.items) {
      const raw = values[item.sku];
      const qty = Number(raw);

      if (raw === '' || raw === undefined || !Number.isInteger(qty) || qty < 0) {
        setError(`Enter a whole number of 0 or more for ${item.sku}.`);
        return;
      }

      items.push({ sku: item.sku, supplierDeclaredQty: qty });
    }

    setSaving(true);

    try {
      await recordSupplierClaim(shipment._id, items);
      setOpen(false);
      onSaved();
    } catch (failure) {
      setError(failure.message || 'Could not record the supplier declaration.');
    } finally {
      setSaving(false);
    }
  }

  if (!open) {
    return (
      <button
        type="button"
        className="btn btn-secondary btn-sm recon-claim-toggle"
        onClick={() => setOpen(true)}
        aria-expanded="false"
      >
        <FileSignature aria-hidden="true" />
        Record supplier declared qty
      </button>
    );
  }

  return (
    <form className="recon-claim-form" onSubmit={handleSubmit} noValidate>
      <p className="recon-claim-title">
        <FileSignature aria-hidden="true" />
        Supplier declared quantities
      </p>
      <p className="recon-claim-hint">
        These are the units the supplier says it shipped. They are recorded on the audit
        chain and never overwrite the warehouse receipt.
      </p>

      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}

      <div className="recon-claim-rows">
        {shipment.items.map((item) => (
          <label className="recon-claim-row" key={item.sku}>
            <span className="recon-claim-sku mono">{item.sku}</span>
            <span className="recon-claim-ordered">of {item.orderedQty} ordered</span>
            <input
              className="field-input recon-claim-input"
              type="number"
              min="0"
              step="1"
              inputMode="numeric"
              value={values[item.sku]}
              onChange={(event) => update(item.sku, event.target.value)}
              aria-label={`Declared quantity for ${item.sku}`}
            />
          </label>
        ))}
      </div>

      <div className="form-actions">
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={() => setOpen(false)}
          disabled={saving}
        >
          Cancel
        </button>
        <button type="submit" className="btn btn-primary btn-sm" disabled={saving} aria-busy={saving}>
          {saving ? 'Recording…' : 'Record declaration'}
        </button>
      </div>
    </form>
  );
}

export default function ShipmentDetail() {
  const { id } = useParams();
  const { user } = useAuth();

  const [shipment, setShipment] = useState(null);
  const [timeline, setTimeline] = useState([]);
  const [evidence, setEvidence] = useState([]);
  const [disputes, setDisputes] = useState([]);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);

  const [suppliers, setSuppliers] = useState([]);

  const [verification, setVerification] = useState(null);
  const [verifying, setVerifying] = useState(false);
  const [verifyError, setVerifyError] = useState(null);

  const [receiptNotice, setReceiptNotice] = useState(null);
  const [claimNotice, setClaimNotice] = useState(null);
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState(null);

  /** Verifies the stored chain; the sticky badge starts from this verdict. */
  const runVerify = useCallback(async () => {
    setVerifying(true);
    setVerifyError(null);

    try {
      setVerification(await verifyShipment(id));
    } catch (error) {
      setVerification(null);
      setVerifyError(error);
    } finally {
      setVerifying(false);
    }
  }, [id]);

  /**
   * One loader for the whole page. `silent` refreshes after a mutation without
   * replacing the page with a spinner.
   */
  const loadAll = useCallback(
    async ({ silent = false } = {}) => {
      if (!silent) {
        setLoading(true);
      }

      setLoadError(null);
      // Any reload may have moved the chain, so an earlier verdict is stale.
      setVerification(null);

      try {
        const [loadedShipment, events, files, allDisputes] = await Promise.all([
          getShipment(id),
          getTimeline(id),
          listEvidence(id),
          // A failure here must not hide the shipment itself.
          listDisputes().catch(() => []),
        ]);

        setShipment(loadedShipment);
        setTimeline(events);
        setEvidence(files);
        setDisputes(allDisputes);

        // Verify automatically so the page never opens on "Unverified"; the
        // request runs alongside the first paint instead of delaying it.
        runVerify();
      } catch (error) {
        setLoadError(error);
      } finally {
        if (!silent) {
          setLoading(false);
        }
      }
    },
    [id, runVerify]
  );

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  // Only procurement/admin may read the supplier directory; other roles fall
  // back to a short reference rather than showing nothing.
  useEffect(() => {
    if (!user || (user.role !== 'procurement' && user.role !== 'admin')) {
      return undefined;
    }

    let active = true;

    listSuppliers()
      .then((list) => {
        if (active) {
          setSuppliers(list);
        }
      })
      .catch(() => {
        // The name is cosmetic; a failure must not break the page.
      });

    return () => {
      active = false;
    };
  }, [user]);

  const supplierName = useMemo(() => {
    if (!shipment) {
      return '—';
    }

    const populated = shipment.supplierId && shipment.supplierId.name;

    if (populated) {
      return populated;
    }

    if (shipment.supplierName) {
      return shipment.supplierName;
    }

    const known = suppliers.find(
      (supplier) => String(supplier.id) === String(shipment.supplier)
    );

    if (known) {
      return known.name;
    }

    if (user && String(user._id) === String(shipment.supplier)) {
      return user.name;
    }

    return `Supplier ${String(shipment.supplier).slice(-6)}`;
  }, [shipment, suppliers, user]);

  const dispute = useMemo(
    () =>
      disputes.find((item) => shipmentIdOf(item.shipment) === String(shipment && shipment._id)) ||
      null,
    [disputes, shipment]
  );

  /** Three-way totals: ordered, supplier-declared (nullable) and received. */
  const totals = useMemo(() => {
    const items = (shipment && shipment.items) || [];
    const sum = (key) =>
      items.reduce((total, item) => total + (Number(item[key]) || 0), 0);

    const declaredKnown = items.some(
      (item) => item.supplierDeclaredQty !== null && item.supplierDeclaredQty !== undefined
    );
    const receivedKnown =
      Boolean(shipment && shipment.status !== 'po_created') &&
      items.some((item) => item.receivedQty !== null && item.receivedQty !== undefined);

    return {
      ordered: sum('orderedQty'),
      declared: declaredKnown ? sum('supplierDeclaredQty') : null,
      received: receivedKnown ? sum('receivedQty') : null,
      missing: sum('missingQty'),
      damaged: sum('damagedQty'),
    };
  }, [shipment]);

  async function handleReceived(result) {
    const opened = result.dispute;

    setReceiptNotice(
      opened
        ? `Receipt recorded. A dispute was opened automatically for ${opened.shortageQty} missing and ${opened.damagedQty} damaged units (${formatMoney(
            opened.financialExposureCents
          )} exposure).`
        : 'Receipt recorded. Every unit arrived in full, so no dispute was opened.'
    );

    // The chain moved: any earlier verdict is about a different chain state.
    setVerification(null);
    await loadAll({ silent: true });
  }

  async function handleClaimSaved() {
    setClaimNotice('Supplier declaration recorded and appended to the audit chain.');
    setVerification(null);
    await loadAll({ silent: true });
  }

  async function handleCopyLink() {
    setCopyError(null);

    const url = `${window.location.origin}/verify/${shipment.publicVerifyToken}`;

    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopyError('Could not copy automatically — select the link and copy it manually.');
    }
  }

  if (loading) {
    return (
      <div className="page">
        <div className="container">
          <div className="page-loading" role="status" aria-live="polite">
            <span className="spinner" aria-hidden="true" />
            Loading shipment…
          </div>
        </div>
      </div>
    );
  }

  if (loadError) {
    if (loadError.status === 404) {
      return (
        <PageState title="Shipment not found">
          <p className="card-text">
            This shipment does not exist, or your account does not have access to it.
          </p>
        </PageState>
      );
    }

    return (
      <PageState title="Could not load this shipment">
        <p className="card-text">{loadError.message || 'Unknown error.'}</p>
        <div className="alert-actions">
          <button type="button" className="btn btn-secondary" onClick={() => loadAll()}>
            Try again
          </button>
        </div>
      </PageState>
    );
  }

  if (!shipment) {
    return (
      <PageState title="Shipment not found">
        <p className="card-text">This shipment could not be loaded.</p>
      </PageState>
    );
  }

  const canReceive =
    user &&
    (user.role === 'warehouse' || user.role === 'admin') &&
    shipment.status === 'po_created';

  const canUpdateDispute = user && (user.role === 'procurement' || user.role === 'admin');
  const verifyUrl = `/verify/${shipment.publicVerifyToken}`;
  const verifyAbsoluteUrl = `${window.location.origin}${verifyUrl}`;

  const hasDiscrepancy = totals.missing + totals.damaged > 0;
  const receivedPending = shipment.status === 'po_created' || totals.received === null;

  // The two-party claim can disagree with the count even when nothing is
  // missing on paper, so compare the totals once both sides exist.
  const declaredMismatch =
    totals.declared !== null && totals.received !== null && totals.declared !== totals.received;
  const declaredGap = declaredMismatch ? totals.declared - totals.received : 0;

  const canClaim =
    user &&
    (user.role === 'supplier' || user.role === 'admin') &&
    shipment.status !== 'resolved' &&
    totals.declared === null;

  return (
    <div className="page">
      <div className="container">
        <Link className="back-link" to="/dashboard">
          ← Back to shipments
        </Link>

        <header className="shipment-header">
          <div className="shipment-head-main">
            <div className="shipment-title-row">
              <h1>{shipment.poNumber}</h1>
              <StatusBadge status={shipment.status} />
              {shipment.chainHeadSignature && (
                <span
                  className="badge badge-success signed-badge"
                  title={`chainHeadSignature ${shipment.chainHeadSignature}`}
                >
                  HMAC-SHA256 signed
                </span>
              )}
            </div>
            <p className="text-muted shipment-head-sub">
              Supplier <strong>{supplierName}</strong> · Created{' '}
              {formatDateTime(shipment.createdAt)}
            </p>
          </div>

          <div className="shipment-header-actions">
            <a className="btn btn-primary" href={getReportPdfUrl(shipment._id)}>
              <FileText aria-hidden="true" />
              Download PDF report
            </a>
            <a className="btn btn-secondary" href={getReceiptUrl(shipment._id)}>
              <FileJson aria-hidden="true" />
              Download signed receipt (JSON)
            </a>
          </div>
        </header>

        <section className="recon-hero" aria-labelledby="recon-hero-title">
          <div className="recon-hero-head">
            <div>
              <h2 className="recon-hero-title" id="recon-hero-title">
                Three-way reconciliation
              </h2>
              <p className="recon-hero-sub">
                What was ordered, what the supplier declared, and what the warehouse actually
                counted.
              </p>
            </div>
            <span className="recon-hero-tag mono">{shipment.poNumber}</span>
          </div>

          <div className="recon-flow">
            <div className="recon-metric">
              <span className="recon-metric-label">
                <ClipboardList aria-hidden="true" />
                Ordered
              </span>
              <span className="recon-metric-value">{totals.ordered}</span>
              <span className="recon-metric-unit">units</span>
            </div>

            <ArrowRight className="recon-arrow" aria-hidden="true" />

            <div
              className={`recon-metric ${totals.declared === null ? 'is-empty' : ''} ${
                declaredMismatch ? 'recon-metric--mismatch' : ''
              }`}
            >
              <span className="recon-metric-label">
                <FileSignature aria-hidden="true" />
                Supplier declared
              </span>
              <span className="recon-metric-value">
                {totals.declared === null ? '—' : totals.declared}
              </span>
              <span className="recon-metric-unit">
                {totals.declared === null ? 'not yet declared' : 'units'}
              </span>
              {declaredMismatch && (
                <span className="recon-mismatch-badge">
                  <TriangleAlert aria-hidden="true" />
                  Declared ≠ received
                </span>
              )}
            </div>

            <ArrowRight className="recon-arrow" aria-hidden="true" />

            <div
              className={`recon-metric ${receivedPending ? 'is-empty' : ''} ${
                declaredMismatch ? 'recon-metric--mismatch' : ''
              }`}
            >
              <span className="recon-metric-label">
                <PackageCheck aria-hidden="true" />
                Warehouse received
              </span>
              <span className="recon-metric-value">
                {receivedPending ? 'Pending' : totals.received}
              </span>
              <span className="recon-metric-unit">
                {receivedPending ? 'awaiting receipt' : 'units'}
              </span>
              {declaredMismatch && (
                <span className="recon-mismatch-badge">
                  <TriangleAlert aria-hidden="true" />
                  {declaredGap > 0
                    ? `${declaredGap} fewer than declared`
                    : `${Math.abs(declaredGap)} more than declared`}
                </span>
              )}
            </div>
          </div>

          <div
            className={`recon-callout ${
              hasDiscrepancy ? 'recon-callout--warn' : 'recon-callout--ok'
            }`}
            role="status"
          >
            {hasDiscrepancy ? (
              <>
                <TriangleAlert aria-hidden="true" />
                <span>
                  <strong>{totals.missing}</strong> missing ·{' '}
                  <strong>{totals.damaged}</strong> damaged ·{' '}
                  <strong>{formatMoney(shipment.financialExposureCents)}</strong> exposure
                </span>
              </>
            ) : (
              <>
                <PackageCheck aria-hidden="true" />
                <span>
                  Clean delivery · <strong>{formatMoney(shipment.financialExposureCents)}</strong>{' '}
                  exposure
                </span>
              </>
            )}
          </div>

          {canClaim && (
            <SupplierClaimForm shipment={shipment} onSaved={handleClaimSaved} />
          )}
        </section>

        <dl className="shipment-facts">
          <div>
            <dt>Financial exposure</dt>
            <dd>{formatMoney(shipment.financialExposureCents)}</dd>
          </div>
          <div>
            <dt>Chained events</dt>
            <dd>{timeline.length}</dd>
          </div>
          <div className="shipment-facts-hash">
            <dt>Chain head</dt>
            <dd className="mono" title={shipment.chainHead || undefined}>
              {shipment.chainHead ? truncateHash(shipment.chainHead) : '— (no events yet)'}
            </dd>
          </div>
        </dl>

        {receiptNotice && (
          <div className="alert alert-success shipment-notice" role="status">
            {receiptNotice}
          </div>
        )}

        {claimNotice && (
          <div className="alert alert-success shipment-notice" role="status">
            {claimNotice}
          </div>
        )}

        <section className="proof-bar" aria-label="Public proof link">
          <span className="proof-bar-label">
            <Link2 aria-hidden="true" />
            Public proof
          </span>
          <code className="mono proof-bar-url" title={verifyAbsoluteUrl}>
            {verifyAbsoluteUrl}
          </code>
          <div className="proof-bar-actions">
            <a
              className="btn btn-ghost btn-sm"
              href={verifyUrl}
              target="_blank"
              rel="noreferrer"
            >
              <ExternalLink aria-hidden="true" />
              Open
            </a>
            <button type="button" className="btn btn-ghost btn-sm" onClick={handleCopyLink}>
              {copied ? 'Copied ✓' : 'Copy'}
            </button>
          </div>
          {copyError && (
            <p className="field-error proof-bar-error" role="alert">
              {copyError}
            </p>
          )}
        </section>

        <section className="card shipment-items-card">
          <div className="section-heading-row">
            <div>
              <h2 className="card-title">Line items</h2>
              <p className="card-text">
                Quantities and prices are frozen at PO time; received, damaged and missing
                counts are filled in by the warehouse receipt.
              </p>
            </div>
          </div>

          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">SKU</th>
                  <th scope="col">Item name</th>
                  <th scope="col">Unit price</th>
                  <th scope="col">Ordered</th>
                  <th scope="col">Declared</th>
                  <th scope="col">Received</th>
                  <th scope="col">Damaged</th>
                  <th scope="col">Missing</th>
                  <th scope="col">Exposure</th>
                </tr>
              </thead>
              <tbody>
                {shipment.items.map((item) => (
                  <tr key={item.sku}>
                    <td className="mono">{item.sku}</td>
                    <td>{item.name}</td>
                    <td className="num">{formatMoney(item.unitPriceCents)}</td>
                    <td className="num">{item.orderedQty}</td>
                    <td className="num">
                      {item.supplierDeclaredQty === null ||
                      item.supplierDeclaredQty === undefined
                        ? '—'
                        : item.supplierDeclaredQty}
                    </td>
                    <td className="num">{item.receivedQty ?? 0}</td>
                    <td className="num">{item.damagedQty ?? 0}</td>
                    <td className="num">{item.missingQty ?? 0}</td>
                    <td className="num">{formatMoney(lineExposureCents(item))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {canReceive && <ReceiptForm shipment={shipment} onReceived={handleReceived} />}

        <ChainTimeline
          events={timeline}
          shipmentId={shipment._id}
          canDemo={Boolean(user && user.role === 'admin')}
          verification={verification}
          verifying={verifying}
          verifyError={verifyError}
          onVerify={runVerify}
        />

        <EvidenceManager
          shipmentId={shipment._id}
          evidence={evidence}
          onUploaded={() => loadAll({ silent: true })}
        />

        {dispute && (
          <DisputeRoom
            dispute={dispute}
            canUpdateStatus={Boolean(canUpdateDispute)}
            onChange={() => loadAll({ silent: true })}
          />
        )}
      </div>
    </div>
  );
}
