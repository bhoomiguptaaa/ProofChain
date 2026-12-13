import { useEffect, useState } from 'react';
import { Check, TriangleAlert } from 'lucide-react';

import { addDisputeComment, updateDisputeStatus } from '../../api/disputes';
import {
  DISPUTE_STATUS_LABELS,
  DISPUTE_STATUS_OPTIONS,
  RESOLUTION_OUTCOME_OPTIONS,
  formatDateTime,
  formatDollars,
  formatMoney,
  resolutionOutcomeLabel,
} from './helpers';

function formatResolvedAmount(record) {
  if (record.resolutionAmount !== null && record.resolutionAmount !== undefined) {
    return formatDollars(record.resolutionAmount);
  }

  if (record.resolvedAmountCents !== null && record.resolvedAmountCents !== undefined) {
    return formatMoney(record.resolvedAmountCents);
  }

  return null;
}

const STATUS_BADGES = {
  open: 'badge-warning',
  supplier_responded: 'badge-info',
  under_review: 'badge-info',
  escalated: 'badge-danger',
  resolved: 'badge-success',
};

/** The happy path through a dispute; `escalated` sits on the review step. */
const STEPS = [
  { key: 'open', label: 'Open' },
  { key: 'supplier_responded', label: 'Supplier responded' },
  { key: 'under_review', label: 'Under review' },
  { key: 'resolved', label: 'Resolved' },
];

const STEP_INDEX = {
  open: 0,
  supplier_responded: 1,
  under_review: 2,
  escalated: 2,
  resolved: 3,
};

/**
 * Dispute thread. Comments and status changes both append events to the
 * shipment chain, so every action here refreshes the parent's timeline too.
 */
export default function DisputeRoom({ dispute, canUpdateStatus, onChange }) {
  const [message, setMessage] = useState('');
  const [commentError, setCommentError] = useState(null);
  const [commenting, setCommenting] = useState(false);

  const [nextStatus, setNextStatus] = useState(DISPUTE_STATUS_OPTIONS[0].value);
  const [note, setNote] = useState('');
  const [statusError, setStatusError] = useState(null);
  const [updating, setUpdating] = useState(false);
  const [notice, setNotice] = useState(null);

  // Resolution detail, only asked for when the next status is `resolved`. The
  // amount starts at the dispute's own exposure so the common case is one click.
  const [resolutionOutcome, setResolutionOutcome] = useState('');
  const [resolvedDollars, setResolvedDollars] = useState('');

  const resolved = dispute.status === 'resolved';
  const comments = dispute.comments || [];
  const exposureDollars = ((Number(dispute.financialExposureCents) || 0) / 100).toFixed(2);

  // A different dispute (or a refreshed exposure) gets a fresh default amount.
  useEffect(() => {
    setResolvedDollars(exposureDollars);
  }, [dispute._id, exposureDollars]);

  // Avoid defaulting the dropdown to the status the dispute is already in.
  useEffect(() => {
    setNextStatus((current) => {
      if (current !== dispute.status) {
        return current;
      }

      const fallback = DISPUTE_STATUS_OPTIONS.find(
        (option) => option.value !== dispute.status
      );
      return fallback ? fallback.value : 'resolved';
    });
  }, [dispute._id, dispute.status]);

  const resolving = nextStatus === 'resolved';
  const activeStep = STEP_INDEX[dispute.status] ?? 0;
  const resolvedAmountText = formatResolvedAmount(dispute);

  async function handleComment(event) {
    event.preventDefault();
    setCommentError(null);
    setNotice(null);

    if (message.trim().length < 2) {
      setCommentError({ message: 'Write at least two characters.' });
      return;
    }

    setCommenting(true);

    try {
      await addDisputeComment(dispute._id, message.trim());
      setMessage('');
      onChange();
    } catch (failure) {
      setCommentError(failure);
    } finally {
      setCommenting(false);
    }
  }

  async function handleStatusChange(event) {
    event.preventDefault();
    setStatusError(null);
    setNotice(null);
    setUpdating(true);

    // Resolution detail is only meaningful on the closing transition, and both
    // fields are required there: an outcome without an amount (or the reverse)
    // leaves the record ambiguous.
    const parsedAmount =
      resolving && resolvedDollars.trim() !== '' ? Number(resolvedDollars) : null;
    const resolutionAmount =
      resolving && parsedAmount !== null && Number.isFinite(parsedAmount)
        ? Math.round(parsedAmount * 100) / 100
        : undefined;

    if (resolving && !resolutionOutcome) {
      setStatusError({ message: 'Choose a resolution outcome before resolving.' });
      setUpdating(false);
      return;
    }

    if (resolving && (resolutionAmount === undefined || resolutionAmount < 0)) {
      setStatusError({ message: 'Enter a resolution amount of 0 or more.' });
      setUpdating(false);
      return;
    }

    try {
      const updated = await updateDisputeStatus(dispute._id, {
        status: nextStatus,
        ...(note.trim() ? { note: note.trim() } : {}),
        ...(resolving ? { resolutionOutcome, resolutionAmount } : {}),
      });

      const updatedAmountText = formatResolvedAmount(updated);

      setNote('');
      setNotice(
        updated.status === 'resolved'
          ? `Dispute resolved as ${resolutionOutcomeLabel(updated.resolutionOutcome)}${
              updatedAmountText === null
                ? ' with no money settled.'
                : ` for ${updatedAmountText}.`
            }`
          : `Dispute status is now ${
              DISPUTE_STATUS_LABELS[updated.status] || updated.status
            }.`
      );
      onChange();
    } catch (failure) {
      setStatusError(failure);
    } finally {
      setUpdating(false);
    }
  }

  return (
    <section className="card dispute-card">
      <div className="section-heading-row">
        <div>
          <h2 className="card-title">Dispute</h2>
          <p className="card-text">
            Opened when the receipt did not match the purchase order. Comments and status
            changes are appended to the shipment's hash chain.
          </p>
        </div>
        <span className={`badge ${STATUS_BADGES[dispute.status] || 'badge-neutral'}`}>
          {DISPUTE_STATUS_LABELS[dispute.status] || dispute.status}
        </span>
      </div>

      <ol className="stepper" aria-label="Dispute progress">
        {STEPS.map((step, index) => {
          const state =
            index < activeStep ? 'is-done' : index === activeStep ? 'is-active' : '';

          return (
            <li className={`stepper-step ${state}`.trim()} key={step.key}>
              <span className="stepper-dot" aria-hidden="true">
                {index < activeStep ? <Check /> : index + 1}
              </span>
              <span className="stepper-label">{step.label}</span>
            </li>
          );
        })}
      </ol>

      {dispute.status === 'escalated' && (
        <p className="dispute-escalated" role="status">
          <TriangleAlert aria-hidden="true" />
          This dispute is escalated and needs a decision from procurement.
        </p>
      )}

      {dispute.summary && <p className="dispute-summary">{dispute.summary}</p>}

      <dl className="dispute-facts">
        <div>
          <dt>Shortage</dt>
          <dd>{dispute.shortageQty ?? 0} units</dd>
        </div>
        <div>
          <dt>Damaged</dt>
          <dd>{dispute.damagedQty ?? 0} units</dd>
        </div>
        <div>
          <dt>Financial exposure</dt>
          <dd>{formatMoney(dispute.financialExposureCents)}</dd>
        </div>
      </dl>

      {resolved && (
        <div className="resolution-summary">
          <h3 className="resolution-summary-title">Resolution summary</h3>
          <dl className="resolution-summary-grid">
            <div>
              <dt>Outcome</dt>
              <dd>{resolutionOutcomeLabel(dispute.resolutionOutcome)}</dd>
            </div>
            <div>
              <dt>Resolution amount</dt>
              <dd>{resolvedAmountText ?? 'No money settled'}</dd>
            </div>
            <div>
              <dt>Resolved at</dt>
              <dd>{formatDateTime(dispute.resolvedAt)}</dd>
            </div>
          </dl>
        </div>
      )}

      <h3 className="dispute-heading dispute-heading--thread">Thread</h3>

      {comments.length === 0 ? (
        <p className="text-muted">No comments yet.</p>
      ) : (
        <ol className="dispute-thread">
          {comments.map((comment, index) => (
            <li className="dispute-comment" key={comment._id || `${comment.createdAt}-${index}`}>
              <div className="dispute-comment-head">
                <span className="badge badge-neutral role-badge">
                  {comment.authorRole || 'system'}
                </span>
                <time dateTime={comment.createdAt}>
                  {formatDateTime(comment.createdAt)}
                </time>
              </div>
              <p className="dispute-message">{comment.message}</p>
            </li>
          ))}
        </ol>
      )}

      {resolved ? (
        <p className="alert alert-info dispute-readonly">
          This dispute is resolved, so the thread is read-only.
        </p>
      ) : (
        <form className="form dispute-comment-form" onSubmit={handleComment} noValidate>
          {commentError && (
            <div className="alert alert-error" role="alert">
              {commentError.message || 'Could not post this comment.'}
            </div>
          )}

          <div className="field">
            <label className="field-label" htmlFor="dispute-message">
              Add a comment
            </label>
            <textarea
              id="dispute-message"
              className="field-input dispute-textarea"
              rows="3"
              maxLength="2000"
              value={message}
              onChange={(event) => setMessage(event.target.value)}
              placeholder="Add context, a commitment, or a resolution proposal."
            />
          </div>

          <div className="form-actions">
            <button
              type="submit"
              className="btn btn-primary"
              disabled={commenting}
              aria-busy={commenting}
            >
              {commenting ? 'Posting…' : 'Post comment'}
            </button>
          </div>
        </form>
      )}

      {canUpdateStatus && !resolved && (
        <form className="form dispute-status-form" onSubmit={handleStatusChange} noValidate>
          <h3 className="dispute-heading">Update status</h3>

          {notice && (
            <div className="alert alert-success" role="status">
              {notice}
            </div>
          )}

          {statusError && (
            <div className="alert alert-error" role="alert">
              {statusError.message || 'Could not update the dispute status.'}
            </div>
          )}

          <div className="form-grid two-col">
            <div className="field">
              <label className="field-label" htmlFor="dispute-status">
                New status
              </label>
              <select
                id="dispute-status"
                className="field-input"
                value={nextStatus}
                onChange={(event) => setNextStatus(event.target.value)}
              >
                {DISPUTE_STATUS_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="field">
              <label className="field-label" htmlFor="dispute-status-note">
                Note (optional)
              </label>
              <input
                id="dispute-status-note"
                className="field-input"
                type="text"
                maxLength="1000"
                value={note}
                onChange={(event) => setNote(event.target.value)}
                placeholder="Recorded on the audit chain"
              />
            </div>
          </div>

          {resolving && (
            <div className="resolution-fields">
              <p className="resolution-fields-hint">
                Resolving closes the dispute. Both values are recorded on the audit chain
                with the RESOLVED event.
              </p>

              <div className="form-grid two-col">
                <div className="field">
                  <label className="field-label" htmlFor="dispute-outcome">
                    Outcome
                  </label>
                  <select
                    id="dispute-outcome"
                    className="field-input"
                    value={resolutionOutcome}
                    onChange={(event) => setResolutionOutcome(event.target.value)}
                    required
                  >
                    <option value="">Select an outcome…</option>
                    {RESOLUTION_OUTCOME_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="field">
                  <label className="field-label" htmlFor="dispute-amount">
                    Resolution amount ($)
                  </label>
                  <input
                    id="dispute-amount"
                    className="field-input"
                    type="number"
                    min="0"
                    step="0.01"
                    inputMode="decimal"
                    value={resolvedDollars}
                    onChange={(event) => setResolvedDollars(event.target.value)}
                    placeholder="0.00"
                    required
                  />
                  <p className="field-hint">
                    Defaults to the {formatMoney(dispute.financialExposureCents)} exposure.
                    Enter 0 if no money changed hands.
                  </p>
                </div>
              </div>
            </div>
          )}

          <div className="form-actions">
            <button
              type="submit"
              className="btn btn-secondary"
              disabled={updating}
              aria-busy={updating}
            >
              {updating ? 'Updating…' : 'Update status'}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
