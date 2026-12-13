import { formatDateTime, truncateHash } from './helpers';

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
    </div>
  );
}

/**
 * Chronological audit log plus an on-demand integrity check. Verification is
 * deliberately manual: it is the moment a reader asks "is this still intact?".
 */
export default function ChainTimeline({
  events,
  verification,
  verifying,
  verifyError,
  onVerify,
}) {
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

        <button
          type="button"
          className="btn btn-primary"
          onClick={onVerify}
          disabled={verifying}
          aria-busy={verifying}
        >
          {verifying ? 'Verifying…' : 'Verify chain'}
        </button>
      </div>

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
