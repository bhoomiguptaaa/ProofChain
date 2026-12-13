import { Fragment, useState } from 'react';
import {
  CircleCheck,
  ClipboardList,
  FileSignature,
  Link2,
  Lock,
  MessageSquare,
  MessageSquareWarning,
  Package,
  PackageCheck,
  Paperclip,
  RefreshCw,
  ShieldCheck,
  TriangleAlert,
  Truck,
} from 'lucide-react';

import { demoRestoreShipment, demoTamperShipment } from '../../api/shipments';
import CopyButton from './CopyButton';
import { formatDateTime, truncateHash } from './helpers';

/**
 * Event type → dot tone, icon and human label. Tones follow the product's
 * semantic palette: cobalt for the happy path, amber for discrepancies and
 * evidence, red for dispute activity, emerald for closure.
 */
const EVENT_STYLES = {
  PO_CREATED: { tone: 'info', icon: ClipboardList, label: 'PO created' },
  SHIPMENT_CREATED: { tone: 'info', icon: Package, label: 'Shipment created' },
  SHIPMENT_DISPATCHED: { tone: 'info', icon: Truck, label: 'Shipment dispatched' },
  SHIPMENT_DELIVERED: { tone: 'info', icon: PackageCheck, label: 'Shipment delivered' },
  SUPPLIER_CLAIM_RECORDED: {
    tone: 'info',
    icon: FileSignature,
    label: 'Supplier claim recorded',
  },
  RECEIPT_RECORDED: { tone: 'info', icon: PackageCheck, label: 'Receipt recorded' },
  DISCREPANCY_DETECTED: { tone: 'warning', icon: TriangleAlert, label: 'Discrepancy detected' },
  EVIDENCE_ATTACHED: { tone: 'warning', icon: Paperclip, label: 'Evidence attached' },
  EVIDENCE_UPLOADED: { tone: 'warning', icon: Paperclip, label: 'Evidence uploaded' },
  DISPUTE_OPENED: { tone: 'danger', icon: MessageSquareWarning, label: 'Dispute opened' },
  DISPUTE_COMMENT: { tone: 'danger', icon: MessageSquare, label: 'Dispute comment' },
  DISPUTE_COMMENTED: { tone: 'danger', icon: MessageSquare, label: 'Dispute comment' },
  DISPUTE_STATUS_CHANGED: { tone: 'danger', icon: RefreshCw, label: 'Dispute status changed' },
  STATUS_CHANGED: { tone: 'danger', icon: RefreshCw, label: 'Status changed' },
  RESOLVED: { tone: 'success', icon: CircleCheck, label: 'Dispute resolved' },
  SHIPMENT_CLOSED: { tone: 'success', icon: Lock, label: 'Shipment closed' },
};

const FALLBACK_STYLE = { tone: 'info', icon: Package, label: null };

function styleFor(eventType) {
  return EVENT_STYLES[eventType] || FALLBACK_STYLE;
}

/** HMAC verdict for the stored chain head; independent of the chain recompute. */
function SignatureStatus({ result }) {
  if (!result.chainHeadSignature) {
    return (
      <div className="verify-signature">
        <span className="sig-badge sig-badge--unknown">HMAC-SHA256 head signature: none</span>
      </div>
    );
  }

  return (
    <div className="verify-signature">
      <span
        className={`sig-badge ${
          result.signatureValid ? 'sig-badge--valid' : 'sig-badge--invalid'
        }`}
      >
        HMAC-SHA256 {result.signatureValid ? 'Signature Valid ✓' : 'Signature Invalid ✗'}
      </span>
      <code className="mono sig-hash" title={result.chainHeadSignature}>
        {truncateHash(result.chainHeadSignature)}
      </code>
    </div>
  );
}

/** Green/red verdict for a chain recomputation. */
function VerifyBanner({ result }) {
  if (result.valid) {
    return (
      <div className="card verify-result verify-result--valid chain-verdict" role="status">
        <div className="verify-banner">
          <span className="verify-icon" aria-hidden="true">
            ✓
          </span>
          Chain valid
        </div>
        <dl className="verify-meta">
          <div>
            <dt>Chained events</dt>
            <dd>{result.totalEvents}</dd>
          </div>
          <div className="verify-hash">
            <dt>Head SHA-256 hash</dt>
            <dd className="mono">{result.headHash || '— (no events yet)'}</dd>
          </div>
        </dl>
        <SignatureStatus result={result} />
      </div>
    );
  }

  return (
    <div className="card verify-result verify-result--broken chain-verdict" role="alert">
      <div className="verify-banner">
        <span className="verify-icon" aria-hidden="true">
          ✕
        </span>
        Integrity compromised
      </div>
      <p className="verify-reason">
        First broken event: <strong>{result.firstBrokenSeq ?? 'unknown'}</strong> · Reason:{' '}
        <code>{result.reason || 'UNKNOWN'}</code>
      </p>
      <p className="verify-explainer">
        {result.signatureValid === false
          ? 'Neither the stored head nor the event hashes match the original record.'
          : result.firstBrokenSeq != null
            ? `The signed head matches the original record; event #${result.firstBrokenSeq} no longer does.`
            : 'The signed head no longer matches the recomputed chain.'}
      </p>
      <SignatureStatus result={result} />
    </div>
  );
}

/** Sticky one-line verdict: valid, broken, verifying, or not yet checked. */
function ChainStatus({ verification, verifying, eventCount }) {
  if (!verification) {
    return (
      <span className="chain-status chain-status--idle">
        <ShieldCheck aria-hidden="true" />
        {eventCount} chained {eventCount === 1 ? 'event' : 'events'} ·{' '}
        {verifying ? 'Verifying…' : 'Unverified'}
      </span>
    );
  }

  if (verification.valid) {
    return (
      <span className="chain-status chain-status--valid">
        <CircleCheck aria-hidden="true" />
        Chain valid ✓ · {verification.totalEvents ?? eventCount} events
      </span>
    );
  }

  return (
    <span className="chain-status chain-status--broken">
      <TriangleAlert aria-hidden="true" />
      Broken at #{verification.firstBrokenSeq ?? '?'} · {verification.reason || 'UNKNOWN'}
    </span>
  );
}

/**
 * Chronological audit log plus an integrity check. The parent verifies on load
 * so the badge starts from a verdict; the button re-runs it on demand.
 *
 * Admins also get the demo controls, which corrupt and repair one event
 * server-side and immediately re-run the same verification, so the banner
 * flips red and back to green in front of the audience.
 */
export default function ChainTimeline({
  events,
  shipmentId,
  canDemo = false,
  verification,
  verifying,
  verifyError,
  onVerify,
}) {
  const [demoBusy, setDemoBusy] = useState(null); // 'tamper' | 'restore'
  const [demoNotice, setDemoNotice] = useState(null);
  // Hashes are the proof, not the story: collapsed until a reader asks for them.
  const [openHashes, setOpenHashes] = useState(() => new Set());

  function toggleHashes(key) {
    setOpenHashes((current) => {
      const next = new Set(current);

      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }

      return next;
    });
  }

  async function runDemo(action) {
    setDemoBusy(action);
    setDemoNotice(null);

    try {
      if (action === 'tamper') {
        await demoTamperShipment(shipmentId);
      } else {
        await demoRestoreShipment(shipmentId);
      }

      setDemoNotice({
        tone: 'info',
        message:
          action === 'tamper'
            ? 'Demo tamper applied: one event payload was rewritten in the database without recomputing its hash. The verification below shows the break.'
            : 'Demo restore applied: the original payload is back, so the chain verifies again.',
      });

      // The point of the demo is the verdict, so always re-verify afterwards.
      await onVerify();
    } catch (failure) {
      if (failure && failure.code === 'DEMO_DISABLED') {
        setDemoNotice({
          tone: 'warning',
          message:
            'Tamper demo is disabled in this environment (DEMO_DISABLED). An operator must set ENABLE_TAMPER_DEMO=true to use these controls.',
        });
      } else {
        setDemoNotice({
          tone: 'error',
          message:
            (failure && failure.message) ||
            'The demo action could not be completed. Try again.',
        });
      }
    } finally {
      setDemoBusy(null);
    }
  }

  return (
    <section className="card chain-card">
      <div className="chain-status-row">
        <ChainStatus
          verification={verification}
          verifying={verifying}
          eventCount={events.length}
        />
      </div>

      <div className="section-heading-row">
        <div>
          <h2 className="card-title">Hash-chained audit timeline</h2>
          <p className="card-text">
            Each event commits to the one before it, so a rewritten or deleted entry breaks
            the chain at an identifiable sequence number.
          </p>
        </div>

        <div className="chain-actions">
          <button
            type="button"
            className="btn btn-primary"
            onClick={onVerify}
            disabled={verifying || Boolean(demoBusy)}
            aria-busy={verifying}
          >
            {verifying ? 'Verifying…' : 'Verify chain'}
          </button>
        </div>
      </div>

      {canDemo && (
        <div className="demo-tools" aria-label="Demo tamper controls">
          <div>
            <p className="demo-tools-label">Demo only · writes to the audit log</p>
            <p className="demo-tools-text">
              Simulating a tamper rewrites one stored event without recomputing its hash;
              restoring puts it back. Both re-run the verification above automatically.
            </p>
          </div>

          <div className="demo-actions">
            <button
              type="button"
              className="btn btn-danger btn-sm"
              onClick={() => runDemo('tamper')}
              disabled={Boolean(demoBusy)}
              aria-busy={demoBusy === 'tamper'}
            >
              {demoBusy === 'tamper' ? 'Tampering…' : 'Simulate tamper'}
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => runDemo('restore')}
              disabled={Boolean(demoBusy)}
              aria-busy={demoBusy === 'restore'}
            >
              {demoBusy === 'restore' ? 'Restoring…' : 'Restore chain'}
            </button>
          </div>
        </div>
      )}

      {demoNotice && (
        <div
          className={`alert ${
            demoNotice.tone === 'error'
              ? 'alert-error'
              : demoNotice.tone === 'warning'
                ? 'alert-warning'
                : 'alert-info'
          } demo-notice`}
          role={demoNotice.tone === 'error' ? 'alert' : 'status'}
        >
          {demoNotice.message}
        </div>
      )}

      {verifyError && (
        <div className="alert alert-error" role="alert">
          Could not verify this chain: {verifyError.message || 'unknown error'}
        </div>
      )}

      {verification && <VerifyBanner result={verification} />}

      {events.length === 0 ? (
        <p className="text-muted chain-empty">No audit events have been recorded yet.</p>
      ) : (
        <ol className="chain-track">
          {events.map((event, index) => {
            const style = styleFor(event.eventType);
            const Icon = style.icon;
            const key = event._id || String(event.seq);
            const showHashes = openHashes.has(key);

            return (
              <Fragment key={key}>
                {index > 0 && (
                  <li className="chain-link-row" aria-hidden="true">
                    <Link2 />
                  </li>
                )}

                <li className={`chain-node chain-node--${style.tone}`}>
                  <span className="chain-dot" aria-hidden="true">
                    <Icon />
                  </span>

                  <div className="chain-body">
                    <div className="chain-event-head">
                      <span className="chain-seq">#{event.seq}</span>
                      <span className="chain-type">{style.label || event.eventType}</span>
                      <span className="badge badge-neutral role-badge">
                        {event.actorRole || 'system'}
                      </span>
                      <time className="chain-time" dateTime={event.timestamp}>
                        {formatDateTime(event.timestamp)}
                      </time>
                    </div>

                    <button
                      type="button"
                      className="chain-hash-toggle"
                      onClick={() => toggleHashes(key)}
                      aria-expanded={showHashes}
                    >
                      {showHashes ? 'Hide hashes' : 'Show hashes'}
                    </button>

                    {showHashes && (
                      <dl className="chain-hashes">
                        <div>
                          <dt>prev</dt>
                          <dd className="mono" title={event.prevHash}>
                            {event.prevHash === 'GENESIS'
                              ? 'GENESIS'
                              : truncateHash(event.prevHash)}
                          </dd>
                          {event.prevHash !== 'GENESIS' && (
                            <CopyButton
                              value={event.prevHash}
                              label={`previous hash for event ${event.seq}`}
                              className="btn btn-ghost btn-sm copy-btn"
                            />
                          )}
                        </div>
                        <div>
                          <dt>hash</dt>
                          <dd className="mono" title={event.hash}>
                            {truncateHash(event.hash)}
                          </dd>
                          <CopyButton
                            value={event.hash}
                            label={`hash for event ${event.seq}`}
                            className="btn btn-ghost btn-sm copy-btn"
                          />
                        </div>
                        {event.fileHash && (
                          <div>
                            <dt>file</dt>
                            <dd className="mono" title={event.fileHash}>
                              {truncateHash(event.fileHash)}
                            </dd>
                            <CopyButton
                              value={event.fileHash}
                              label={`file hash for event ${event.seq}`}
                              className="btn btn-ghost btn-sm copy-btn"
                            />
                          </div>
                        )}
                      </dl>
                    )}
                  </div>
                </li>
              </Fragment>
            );
          })}
        </ol>
      )}
    </section>
  );
}
