import { useState } from 'react';

import { demoRestoreShipment, demoTamperShipment } from '../../api/shipments';
import { formatDateTime, truncateHash } from './helpers';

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
      <SignatureStatus result={result} />
    </div>
  );
}

/**
 * Chronological audit log plus an on-demand integrity check. Verification is
 * deliberately manual: it is the moment a reader asks "is this still intact?".
 *
 * Admins and procurement users also get the demo controls, which corrupt and
 * repair one event server-side and immediately re-run the same verification, so
 * the banner flips red and back to green in front of the audience.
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
        <ol className="chain-list">
          {events.map((event) => (
            <li className="chain-event" key={event._id || event.seq}>
              <div className="chain-event-head">
                <span className="chain-seq">#{event.seq}</span>
                <span className="chain-type">{event.eventType}</span>
                <span className="badge badge-neutral role-badge">
                  {event.actorRole || 'system'}
                </span>
                <time className="chain-time" dateTime={event.timestamp}>
                  {formatDateTime(event.timestamp)}
                </time>
              </div>

              <dl className="chain-hashes">
                <div>
                  <dt>prev</dt>
                  <dd className="mono" title={event.prevHash}>
                    {event.prevHash === 'GENESIS'
                      ? 'GENESIS'
                      : truncateHash(event.prevHash)}
                  </dd>
                </div>
                <div>
                  <dt>hash</dt>
                  <dd className="mono" title={event.hash}>
                    {truncateHash(event.hash)}
                  </dd>
                </div>
                {event.fileHash && (
                  <div>
                    <dt>file</dt>
                    <dd className="mono" title={event.fileHash}>
                      {truncateHash(event.fileHash)}
                    </dd>
                  </div>
                )}
              </dl>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
