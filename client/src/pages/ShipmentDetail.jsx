import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';

import { useAuth } from '../app/AuthContext';
import { listDisputes } from '../api/disputes';
import { listEvidence } from '../api/evidence';
import {
  getReceiptUrl,
  getReportPdfUrl,
  getShipment,
  getTimeline,
  listSuppliers,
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
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState(null);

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
      } catch (error) {
        setLoadError(error);
      } finally {
        if (!silent) {
          setLoading(false);
        }
      }
    },
    [id]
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

  async function handleVerify() {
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
  }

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
            <a className="btn btn-secondary" href={getReportPdfUrl(shipment._id)}>
              Download PDF report
            </a>
            <a className="btn btn-secondary" href={getReceiptUrl(shipment._id)}>
              Download signed receipt (JSON)
            </a>
          </div>
        </header>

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

        <section className="card proof-card">
          <div>
            <h2 className="card-title">Public proof link</h2>
            <p className="card-text">
              Share this with anyone who needs to confirm the delivery record. No account is
              needed, and no pricing, supplier, or evidence data is exposed.
            </p>
          </div>

          <code className="mono proof-url">{verifyUrl}</code>

          <div className="proof-actions">
            <a
              className="btn btn-secondary btn-sm"
              href={verifyUrl}
              target="_blank"
              rel="noreferrer"
            >
              Open proof page
            </a>
            <button type="button" className="btn btn-ghost btn-sm" onClick={handleCopyLink}>
              {copied ? 'Copied ✓' : 'Copy link'}
            </button>
          </div>

          {copyError && (
            <p className="field-error" role="alert">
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
          canDemo={Boolean(canUpdateDispute)}
          verification={verification}
          verifying={verifying}
          verifyError={verifyError}
          onVerify={handleVerify}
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
