/** Shared presentation helpers for the shipment detail view. */

export const STATUS_LABELS = {
  po_created: 'PO created',
  received: 'Received',
  discrepancy_detected: 'Discrepancy detected',
  disputed: 'Disputed',
  resolved: 'Resolved',
};

export const STATUS_BADGES = {
  po_created: 'badge-info',
  received: 'badge-success',
  discrepancy_detected: 'badge-danger',
  disputed: 'badge-warning',
  resolved: 'badge-neutral',
};

export const DISPUTE_STATUS_LABELS = {
  open: 'Open',
  supplier_responded: 'Supplier responded',
  under_review: 'Under review',
  resolved: 'Resolved',
  escalated: 'Escalated',
};

/** Only these moves are offered to procurement/admin; `open` is automatic. */
export const DISPUTE_STATUS_OPTIONS = [
  { value: 'under_review', label: 'Under review' },
  { value: 'escalated', label: 'Escalated' },
  { value: 'resolved', label: 'Resolved' },
];

/** How a resolved dispute can be closed; the server validates the same list. */
export const RESOLUTION_OUTCOME_LABELS = {
  credit_note: 'Credit note',
  replacement: 'Replacement',
  write_off: 'Write-off',
  claim_rejected: 'Claim rejected',
};

export const RESOLUTION_OUTCOME_OPTIONS = Object.entries(RESOLUTION_OUTCOME_LABELS).map(
  ([value, label]) => ({ value, label })
);

/** Falls back to the raw value so an unknown outcome is still readable. */
export function resolutionOutcomeLabel(value) {
  if (!value) {
    return '—';
  }

  return RESOLUTION_OUTCOME_LABELS[value] || value;
}

/** Dollars typed into a form to integer minor units; `null` when blank. */
export function dollarsToCents(value) {
  if (value === '' || value === null || value === undefined) {
    return null;
  }

  const dollars = Number(value);

  return Number.isFinite(dollars) ? Math.round(dollars * 100) : null;
}

const currency = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
});

/** Integer minor units in, `$1,234.56` out. */
export function formatMoney(cents) {
  return currency.format((Number(cents) || 0) / 100);
}

/** Whole currency units in (e.g. 100 or 12.5), `$100.00` out. */
export function formatDollars(amount) {
  return currency.format(Number(amount) || 0);
}

export function formatDateTime(value) {
  if (!value) {
    return '—';
  }

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return '—';
  }

  return date.toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

export function formatBytes(bytes) {
  const value = Number(bytes);

  if (!Number.isFinite(value)) {
    return '—';
  }

  if (value >= 1024 * 1024) {
    return `${(value / (1024 * 1024)).toFixed(2)} MB`;
  }

  if (value >= 1024) {
    return `${(value / 1024).toFixed(1)} KB`;
  }

  return `${value} B`;
}

/** Hashes are long; the prefix is enough to compare at a glance. */
export function truncateHash(hash, length = 16) {
  if (!hash) {
    return '—';
  }

  const value = String(hash);

  return value.length > length ? `${value.slice(0, length)}…` : value;
}

/** `(missing + damaged) x unit price`, the same rule the server applies. */
export function lineExposureCents(item) {
  const missing = Number(item.missingQty) || 0;
  const damaged = Number(item.damagedQty) || 0;
  const unitPrice = Number(item.unitPriceCents) || 0;

  return (missing + damaged) * unitPrice;
}
