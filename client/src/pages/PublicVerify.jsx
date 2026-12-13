import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  BadgeCheck,
  CircleCheck,
  KeyRound,
  Search,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';

import { getSampleProof, verifyPublicToken } from '../api/verify';
import { truncateHash } from '../components/shipment/helpers';

const STATUS_LABELS = {
  po_created: 'PO created',
  received: 'Received',
  disputed: 'Disputed',
  resolved: 'Resolved',
  discrepancy_detected: 'Discrepancy detected',
};

export default function PublicVerify() {
  const { token: tokenParam } = useParams();
  const navigate = useNavigate();

  const [token, setToken] = useState(tokenParam || '');
  const [phase, setPhase] = useState('idle'); // idle | loading | result | notfound | error
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const [sampleLoading, setSampleLoading] = useState(false);
  const [sampleError, setSampleError] = useState(null);

  // The last token we actually verified. It keeps the URL-sync effect from
  // firing a second, identical request right after the sample button runs it.
  const lastVerified = useRef(null);

  const runVerify = useCallback(async (value) => {
    lastVerified.current = value;
    setSampleError(null);
    setPhase('loading');
    setResult(null);
    setError(null);

    try {
      setResult(await verifyPublicToken(value));
      setPhase('result');
    } catch (failure) {
      if (failure && failure.status === 404) {
        setPhase('notfound');
        return;
      }

      setError(failure);
      setPhase('error');
    }
  }, []);

  useEffect(() => {
    if (!tokenParam) {
      return;
    }

    const trimmed = tokenParam.trim();

    if (!trimmed) {
      return;
    }

    if (lastVerified.current === trimmed) {
      return;
    }

    setToken(trimmed);
    runVerify(trimmed);
  }, [tokenParam, runVerify]);

  function handleSubmit(event) {
    event.preventDefault();

    const trimmed = token.trim();

    if (!trimmed) {
      return;
    }

    if (trimmed === tokenParam) {
      runVerify(trimmed);
      return;
    }

    // Put the token in the URL so the proof is shareable.
    navigate(`/verify/${encodeURIComponent(trimmed)}`);
  }

  /** Fetches a demo token, fills the field and verifies it straight away. */
  async function handleSampleProof() {
    setSampleError(null);
    setSampleLoading(true);

    try {
      const sample = await getSampleProof();

      setToken(sample.token);

      if (sample.token !== tokenParam) {
        navigate(`/verify/${encodeURIComponent(sample.token)}`, { replace: true });
      }

      await runVerify(sample.token);
    } catch (failure) {
      setSampleError(failure);
    } finally {
      setSampleLoading(false);
    }
  }

  const statusLabel = result
    ? STATUS_LABELS[result.status] || result.status
    : '';

  // A broken chain never yields a head hash, so distinguishing "no events
  // yet" from "could not be recomputed" matters for the reader.
  const headHashLabel = result
    ? result.headHash ||
      (result.valid ? '— (no events yet)' : 'Not recomputed — chain broken')
    : '';

  // The head signature answers a second question: did the server's key sign
  // this exact head? A rewritten chain fails it even if it verifies internally.
  const signatureLabel = result
    ? result.signatureValid
      ? 'Signature valid ✓'
      : 'Signature invalid ✗'
    : '';

  return (
    <div className="page">
      <div className="container">
        <div className="page-header">
          <h1>Verify a shipment proof</h1>
          <p className="text-muted">
            Paste the verification token from a ProofChain receipt. The chain is recomputed
            server-side; no account is needed and no pricing, supplier, or evidence data is
            exposed.
          </p>
        </div>

        <form className="card form verify-form" onSubmit={handleSubmit}>
          <div className="field">
            <label className="field-label" htmlFor="verify-token">
              Verification token
            </label>
            <input
              id="verify-token"
              className="field-input mono"
              type="text"
              value={token}
              onChange={(event) => setToken(event.target.value)}
              placeholder="e.g. c60a99a8d5734512ee7cdd13493b119e"
              autoComplete="off"
              spellCheck="false"
            />
            <p className="field-hint">
              32–64 lowercase hexadecimal characters, shown to the shipment's participants.
            </p>
          </div>

          {sampleError && (
            <div className="alert alert-error" role="alert">
              Could not load a sample proof: {sampleError.message || 'unknown error'}
            </div>
          )}

          <div className="form-actions">
            <button
              type="submit"
              className="btn btn-primary"
              disabled={phase === 'loading' || token.trim() === ''}
              aria-busy={phase === 'loading'}
            >
              {phase === 'loading' ? 'Verifying…' : 'Verify integrity'}
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={handleSampleProof}
              disabled={sampleLoading || phase === 'loading'}
              aria-busy={sampleLoading}
            >
              <Sparkles aria-hidden="true" />
              {sampleLoading ? 'Loading sample…' : 'Try a sample proof'}
            </button>
          </div>
        </form>

        {phase !== 'result' && (
          <section className="card sample-proof" aria-labelledby="sample-proof-title">
            <h2 className="sample-proof-head" id="sample-proof-title">
              <ShieldCheck aria-hidden="true" />
              What a verified proof looks like
            </h2>

            <div className="sample-proof-card">
              <p className="sample-proof-banner">
                <CircleCheck aria-hidden="true" />
                Chain valid · HMAC signature valid
              </p>
              <div className="sample-proof-rows">
                <span>
                  PO number <code>PO-2026-1001</code>
                </span>
                <span>
                  Head SHA-256 <code>58d94edc2aec…</code>
                </span>
                <span>
                  Head signature <code>90679fbaa766…</code>
                </span>
              </div>
            </div>

            <ol className="sample-steps">
              <li>
                <KeyRound aria-hidden="true" />
                Get the 32-hex token from a shipment's proof link or from a ProofChain
                receipt.
              </li>
              <li>
                <Search aria-hidden="true" />
                Paste it above: the server recomputes every hash and checks the HMAC on the
                head.
              </li>
              <li>
                <BadgeCheck aria-hidden="true" />
                A green banner means the record is intact. A red banner names the first
                broken event and the reason.
              </li>
            </ol>
          </section>
        )}

        {phase === 'loading' && (
          <div className="page-loading" role="status" aria-live="polite">
            <span className="spinner" aria-hidden="true" />
            Recomputing the hash chain…
          </div>
        )}

        {phase === 'notfound' && (
          <div className="alert alert-info verify-feedback" role="status">
            No shipment found for this verification token. Check the token and try again.
          </div>
        )}

        {phase === 'error' && (
          <div className="alert alert-error verify-feedback" role="alert">
            Could not verify this token: {error ? error.message : 'unknown error'}
          </div>
        )}

        {phase === 'result' && result && (
          <div
            className={`card verify-result ${
              result.valid ? 'verify-result--valid' : 'verify-result--broken'
            }`}
          >
            <div className="verify-banner" role="status">
              {result.valid ? (
                <>
                  <span className="verify-icon" aria-hidden="true">
                    ✓
                  </span>
                  Chain valid
                </>
              ) : (
                <>
                  <span className="verify-icon" aria-hidden="true">
                    ✕
                  </span>
                  Integrity compromised
                </>
              )}
            </div>

            {!result.valid && (
              <p className="verify-reason">
                First broken event:{' '}
                <strong>{result.firstBrokenSeq ?? 'unknown'}</strong> · Reason:{' '}
                <code>{result.reason || 'UNKNOWN'}</code>
              </p>
            )}

            <dl className="verify-meta">
              <div>
                <dt>PO number</dt>
                <dd>{result.poNumber}</dd>
              </div>
              <div>
                <dt>Shipment status</dt>
                <dd>{statusLabel}</dd>
              </div>
              <div>
                <dt>Chained events</dt>
                <dd>{result.totalEvents}</dd>
              </div>
              <div>
                <dt>Verified at</dt>
                <dd>{new Date(result.verifiedAt).toLocaleString()}</dd>
              </div>
              <div className="verify-hash">
                <dt>Head SHA-256 hash</dt>
                <dd className="mono">{headHashLabel}</dd>
              </div>
              <div className="verify-signature-row">
                <dt>HMAC-SHA256 head signature</dt>
                <dd>
                  <span
                    className={`sig-badge ${
                      result.signatureValid ? 'sig-badge--valid' : 'sig-badge--invalid'
                    }`}
                  >
                    {signatureLabel}
                  </span>
                  <code
                    className="mono sig-hash"
                    title={result.chainHeadSignature || undefined}
                  >
                    {result.chainHeadSignature
                      ? truncateHash(result.chainHeadSignature)
                      : 'no signature recorded'}
                  </code>
                </dd>
              </div>
            </dl>
          </div>
        )}
      </div>
    </div>
  );
}
