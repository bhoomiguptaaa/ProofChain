import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowDownUp,
  BarChart3,
  CircleCheck,
  PackageCheck,
  Search,
  TrendingUp,
  TriangleAlert,
} from 'lucide-react';

import { useAuth } from '../app/AuthContext';
import {
  createShipment,
  listShipments,
  listSuppliers,
} from '../api/shipments';

const STATUS_LABELS = {
  po_created: 'PO created',
  received: 'Received',
  disputed: 'Disputed',
  resolved: 'Resolved',
  discrepancy_detected: 'Discrepancy',
};

const STATUS_BADGES = {
  po_created: 'badge-info',
  received: 'badge-success',
  disputed: 'badge-warning',
  resolved: 'badge-neutral',
  discrepancy_detected: 'badge-danger',
};

const FILTERS = ['all', 'po_created', 'received', 'disputed', 'resolved'];

/** Ascending severity for the Status sort: what needs attention first. */
const STATUS_ORDER = {
  disputed: 0,
  discrepancy_detected: 1,
  po_created: 2,
  received: 3,
  resolved: 4,
};

const SORT_OPTIONS = [
  { value: 'newest', label: 'Newest' },
  { value: 'exposure', label: 'Highest exposure' },
  { value: 'status', label: 'Status' },
];

const DAY_MS = 24 * 60 * 60 * 1000;

const shortDate = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});

const EMPTY_ITEM = { sku: '', name: '', orderedQty: '1', unitPrice: '' };

const currency = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
});

function formatMoney(cents) {
  return currency.format((Number(cents) || 0) / 100);
}

function formatDate(value) {
  if (!value) {
    return '—';
  }

  const date = new Date(value);

  return Number.isNaN(date.getTime()) ? '—' : shortDate.format(date);
}

/** Missing + damaged units on one shipment; the table's Severity column. */
function severityUnits(shipment) {
  return (Array.isArray(shipment.items) ? shipment.items : []).reduce(
    (sum, item) =>
      sum + (Number(item.missingQty) || 0) + (Number(item.damagedQty) || 0),
    0
  );
}

/**
 * Whole days a dispute has been open. Only disputed shipments have a clock
 * running, so every other status renders an em dash instead of a misleading
 * age for a PO that is simply awaiting a receipt.
 */
function daysOpen(shipment) {
  if (shipment.status !== 'disputed') {
    return null;
  }

  const startedAt = new Date(shipment.createdAt).getTime();

  if (Number.isNaN(startedAt)) {
    return null;
  }

  return Math.max(0, Math.floor((Date.now() - startedAt) / DAY_MS));
}

function emptyForm() {
  return { poNumber: '', supplierId: '', items: [{ ...EMPTY_ITEM }] };
}

/** Client-side checks; the server validates the same rules again. */
function validateForm(form) {
  const errors = {};

  if (!form.poNumber.trim()) {
    errors.poNumber = 'PO number is required.';
  }

  if (!form.supplierId) {
    errors.supplierId = 'Choose a supplier.';
  }

  form.items.forEach((item, index) => {
    if (!item.sku.trim()) {
      errors[`items.${index}.sku`] = 'SKU is required.';
    }

    if (!item.name.trim()) {
      errors[`items.${index}.name`] = 'Item name is required.';
    }

    const qty = Number(item.orderedQty);

    if (!Number.isInteger(qty) || qty < 1) {
      errors[`items.${index}.orderedQty`] = 'Quantity must be a whole number of at least 1.';
    }

    const price = Number(item.unitPrice);

    if (item.unitPrice === '' || !Number.isFinite(price) || price < 0) {
      errors[`items.${index}.unitPrice`] = 'Enter a unit price in dollars (0 or more).';
    }
  });

  return errors;
}

function toCents(dollars) {
  return Math.round(Number(dollars) * 100);
}

/** Animated placeholders: the shape of the page, without the flash of zeros. */
function StatSkeletons() {
  return (
    <div className="stat-grid" aria-hidden="true">
      {[0, 1, 2, 3].map((index) => (
        <div className="stat-card skeleton-card" key={index}>
          <span className="skeleton skeleton-line skeleton-line--sm" />
          <span className="skeleton skeleton-value" />
          <span className="skeleton skeleton-line skeleton-line--xs" />
        </div>
      ))}
    </div>
  );
}

function ChartSkeleton() {
  return (
    <section className="exposure-chart" aria-hidden="true">
      <div className="exposure-chart-head">
        <span className="skeleton skeleton-line skeleton-chart-title" />
        <span className="skeleton skeleton-line skeleton-chart-sub" />
      </div>
      <div className="chart-bars">
        {[0, 1].map((index) => (
          <div className="chart-row" key={index}>
            <span className="skeleton skeleton-line skeleton-line--md" />
            <span className="chart-track skeleton-track" />
            <span className="skeleton skeleton-line skeleton-chart-value" />
          </div>
        ))}
      </div>
    </section>
  );
}

function TableSkeleton({ rows = 5 }) {
  return (
    <div className="table-wrap" aria-hidden="true">
      <table className="data-table skeleton-table">
        <thead>
          <tr>
            {['PO number', 'Supplier', 'Date', 'Status', 'Severity', 'Exposure', 'Days open', ''].map(
              (heading, index) => (
                <th scope="col" key={`${heading}-${index}`}>
                  {heading}
                </th>
              )
            )}
          </tr>
        </thead>
        <tbody>
          {Array.from({ length: rows }, (_, row) => (
            <tr key={row}>
              {Array.from({ length: 8 }, (_, cell) => (
                <td key={cell}>
                  <span className="skeleton skeleton-line" />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function Dashboard() {
  const { user } = useAuth();
  const canCreate = user && (user.role === 'procurement' || user.role === 'admin');

  const [shipments, setShipments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [slowLoad, setSlowLoad] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const [filter, setFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState('newest');

  const [suppliers, setSuppliers] = useState([]);
  const [suppliersError, setSuppliersError] = useState(null);

  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [fieldErrors, setFieldErrors] = useState({});
  const [formError, setFormError] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [successMessage, setSuccessMessage] = useState(null);

  const loadShipments = useCallback(async () => {
    setLoading(true);
    setLoadError(null);

    try {
      setShipments(await listShipments());
    } catch (error) {
      setLoadError(error);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadShipments();
  }, [loadShipments]);

  // A warm API answers in milliseconds; anything past three seconds is almost
  // always the free-tier instance waking up, so say so instead of spinning.
  useEffect(() => {
    if (!loading) {
      setSlowLoad(false);
      return undefined;
    }

    const timer = window.setTimeout(() => setSlowLoad(true), 3000);

    return () => window.clearTimeout(timer);
  }, [loading]);

  useEffect(() => {
    if (!canCreate) {
      return;
    }

    let active = true;

    listSuppliers()
      .then((list) => {
        if (active) {
          setSuppliers(list);
        }
      })
      .catch((error) => {
        if (active) {
          setSuppliersError(error);
        }
      });

    return () => {
      active = false;
    };
  }, [canCreate]);

  const supplierNames = useMemo(
    () => new Map(suppliers.map((supplier) => [String(supplier.id), supplier.name])),
    [suppliers]
  );

  const supplierLabel = useCallback(
    (shipment) => {
      // The list endpoint now populates the supplier, so prefer the real name
      // it sends and only fall back to a client-side directory lookup.
      const populated = shipment.supplierId && shipment.supplierId.name;

      if (populated) {
        return populated;
      }

      if (shipment.supplierName) {
        return shipment.supplierName;
      }

      const known = supplierNames.get(String(shipment.supplier));

      if (known) {
        return known;
      }

      if (user && String(shipment.supplier) === String(user._id)) {
        return user.name;
      }

      // Last resort: a short reference beats pretending to know the name.
      return `Supplier ${String(shipment.supplier).slice(-6)}`;
    },
    [supplierNames, user]
  );

  /**
   * Exposure is split so the cards and the alert banner can never disagree:
   * open exposure is disputed shipments only, recovered is resolved shipments
   * (their snapshotted exposure is the amount that was recovered or written off).
   */
  const stats = useMemo(() => {
    const disputed = shipments.filter((shipment) => shipment.status === 'disputed');
    const resolved = shipments.filter((shipment) => shipment.status === 'resolved');

    const sumExposure = (list) =>
      list.reduce(
        (sum, shipment) => sum + (Number(shipment.financialExposureCents) || 0),
        0
      );

    return {
      total: shipments.length,
      disputed: disputed.length,
      openExposureCents: sumExposure(disputed),
      resolvedRecoveredCents: sumExposure(resolved),
    };
  }, [shipments]);

  /**
   * Roll-up for the reconciliation banner: active disputes only, using the same
   * exposure figure as the Open exposure card. `target` is the first active
   * dispute, so the banner's button always jumps somewhere useful.
   */
  const reconciliation = useMemo(() => {
    const disputed = shipments.filter((shipment) => shipment.status === 'disputed');

    return {
      count: disputed.length,
      affectedUnits: disputed.reduce((sum, shipment) => sum + severityUnits(shipment), 0),
      visible: disputed.length > 0,
    };
  }, [shipments]);

  /** Disputed exposure grouped by supplier, for the compact bar chart. */
  const exposureBySupplier = useMemo(() => {
    const bySupplier = new Map();

    for (const shipment of shipments) {
      if (shipment.status !== 'disputed') {
        continue;
      }

      const label = supplierLabel(shipment);
      bySupplier.set(
        label,
        (bySupplier.get(label) || 0) + (Number(shipment.financialExposureCents) || 0)
      );
    }

    return [...bySupplier.entries()]
      .map(([label, cents]) => ({ label, cents }))
      .sort((a, b) => b.cents - a.cents);
  }, [shipments, supplierLabel]);

  const maxSupplierExposure = useMemo(
    () => exposureBySupplier.reduce((max, row) => Math.max(max, row.cents), 0),
    [exposureBySupplier]
  );

  const visibleShipments = useMemo(() => {
    const term = search.trim().toLowerCase();

    const filtered = shipments
      .filter((shipment) => filter === 'all' || shipment.status === filter)
      .filter(
        (shipment) =>
          term === '' ||
          shipment.poNumber.toLowerCase().includes(term) ||
          supplierLabel(shipment).toLowerCase().includes(term)
      );

    const sorted = [...filtered];

    if (sort === 'exposure') {
      sorted.sort(
        (a, b) =>
          (Number(b.financialExposureCents) || 0) -
          (Number(a.financialExposureCents) || 0)
      );
    } else if (sort === 'status') {
      sorted.sort(
        (a, b) =>
          (STATUS_ORDER[a.status] ?? 9) - (STATUS_ORDER[b.status] ?? 9) ||
          new Date(b.createdAt) - new Date(a.createdAt)
      );
    } else {
      sorted.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    }

    return sorted;
  }, [shipments, filter, search, sort, supplierLabel]);

  /** Drops one stale validation message as soon as its field is edited. */
  function clearFieldError(key) {
    setFieldErrors((current) => {
      if (!(key in current)) {
        return current;
      }

      const next = { ...current };
      delete next[key];
      return next;
    });
  }

  function updateForm(field, value) {
    clearFieldError(field);
    setForm((current) => ({ ...current, [field]: value }));
  }

  function updateItem(index, field, value) {
    clearFieldError(`items.${index}.${field}`);
    setForm((current) => ({
      ...current,
      items: current.items.map((item, itemIndex) =>
        itemIndex === index ? { ...item, [field]: value } : item
      ),
    }));
  }

  function addItem() {
    setForm((current) => ({ ...current, items: [...current.items, { ...EMPTY_ITEM }] }));
  }

  function removeItem(index) {
    setForm((current) => ({
      ...current,
      items: current.items.filter((item, itemIndex) => itemIndex !== index),
    }));
  }

  async function handleCreate(event) {
    event.preventDefault();
    setFormError(null);
    setSuccessMessage(null);

    const errors = validateForm(form);
    setFieldErrors(errors);

    if (Object.keys(errors).length > 0) {
      return;
    }

    setSubmitting(true);

    try {
      const created = await createShipment({
        poNumber: form.poNumber.trim(),
        supplierId: form.supplierId,
        items: form.items.map((item) => ({
          sku: item.sku.trim(),
          name: item.name.trim(),
          orderedQty: Number(item.orderedQty),
          unitPriceCents: toCents(item.unitPrice),
        })),
      });

      setSuccessMessage(`Purchase order ${created.poNumber} created.`);
      setForm(emptyForm());
      setFieldErrors({});
      setFormOpen(false);
      setFilter('all');
      await loadShipments();
    } catch (error) {
      setFormError(error);
      setFieldErrors((error && error.details) || {});
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="page">
      <div className="container">
        <div className="section-heading-row">
          <div>
            <h1>Shipments</h1>
            <p className="text-muted">
              {user.name} <span className="badge badge-neutral role-badge">{user.role}</span>
            </p>
          </div>

          {canCreate && (
            <button
              type="button"
              className="btn btn-primary"
              aria-expanded={formOpen}
              aria-controls="create-po-panel"
              onClick={() => setFormOpen((open) => !open)}
            >
              {formOpen ? 'Close form' : 'Create purchase order'}
            </button>
          )}
        </div>

        {loading && <StatSkeletons />}

        {!loading && (
        <div className="stat-grid">
          <div className="stat-card">
            <div className="stat-card-head">
              <span className="stat-label">Total shipments</span>
              <span className="stat-icon" aria-hidden="true">
                <PackageCheck />
              </span>
            </div>
            <span className="stat-value">{stats.total}</span>
            <span className="stat-footnote">Every PO you can see</span>
          </div>
          <div className="stat-card stat-card--warning">
            <div className="stat-card-head">
              <span className="stat-label">Active disputes</span>
              <span className="stat-icon" aria-hidden="true">
                <TriangleAlert />
              </span>
            </div>
            <span className="stat-value">{stats.disputed}</span>
            <span className="stat-footnote">Shipments still in dispute</span>
          </div>
          <div className="stat-card stat-card--danger">
            <div className="stat-card-head">
              <span className="stat-label">Open exposure</span>
              <span className="stat-icon" aria-hidden="true">
                <TrendingUp />
              </span>
            </div>
            <span className="stat-value">{formatMoney(stats.openExposureCents)}</span>
            <span className="stat-footnote">Disputed shipments only</span>
          </div>
          <div className="stat-card stat-card--success">
            <div className="stat-card-head">
              <span className="stat-label">Resolved / recovered</span>
              <span className="stat-icon" aria-hidden="true">
                <CircleCheck />
              </span>
            </div>
            <span className="stat-value">
              {formatMoney(stats.resolvedRecoveredCents)}
            </span>
            <span className="stat-footnote">Exposure closed on resolved POs</span>
          </div>
        </div>
        )}

        {loading && slowLoad && (
          <div className="alert alert-info cold-start" role="status">
            Waking up the server, this can take up to a minute…
          </div>
        )}

        {successMessage && (
          <div className="alert alert-success dashboard-feedback" role="status">
            {successMessage}
          </div>
        )}

        {canCreate && formOpen && (
          <section className="card create-panel" id="create-po-panel">
            <h2 className="card-title">Create purchase order</h2>

            {suppliersError && (
              <div className="alert alert-error" role="alert">
                Could not load suppliers: {suppliersError.message}
              </div>
            )}

            {formError && (
              <div className="alert alert-error" role="alert">
                {formError.status === 409
                  ? 'A purchase order with that number already exists.'
                  : formError.message || 'Could not create the purchase order.'}
              </div>
            )}

            <form className="form" onSubmit={handleCreate} noValidate>
              <div className="form-grid two-col">
                <div className="field">
                  <label className="field-label" htmlFor="po-number">
                    PO number
                  </label>
                  <input
                    id="po-number"
                    className="field-input"
                    type="text"
                    value={form.poNumber}
                    onChange={(event) => updateForm('poNumber', event.target.value)}
                    placeholder="PO-2026-1003"
                    aria-invalid={fieldErrors.poNumber ? 'true' : undefined}
                    aria-describedby={fieldErrors.poNumber ? 'po-number-error' : undefined}
                  />
                  {fieldErrors.poNumber && (
                    <p className="field-error" id="po-number-error">
                      {fieldErrors.poNumber}
                    </p>
                  )}
                </div>

                <div className="field">
                  <label className="field-label" htmlFor="po-supplier">
                    Supplier
                  </label>
                  <select
                    id="po-supplier"
                    className="field-input"
                    value={form.supplierId}
                    onChange={(event) => updateForm('supplierId', event.target.value)}
                    aria-invalid={fieldErrors.supplierId ? 'true' : undefined}
                    aria-describedby={
                      fieldErrors.supplierId ? 'po-supplier-error' : undefined
                    }
                  >
                    <option value="">Select a supplier…</option>
                    {suppliers.map((supplier) => (
                      <option key={supplier.id} value={supplier.id}>
                        {supplier.name} ({supplier.email})
                      </option>
                    ))}
                  </select>
                  {fieldErrors.supplierId && (
                    <p className="field-error" id="po-supplier-error">
                      {fieldErrors.supplierId}
                    </p>
                  )}
                </div>
              </div>

              <h3 className="line-items-heading">Line items</h3>

              {form.items.map((item, index) => (
                <fieldset className="line-item" key={`item-${index}`}>
                  <legend className="visually-hidden">Line item {index + 1}</legend>

                  <div className="form-grid line-item-grid">
                    <div className="field">
                      <label className="field-label" htmlFor={`item-sku-${index}`}>
                        SKU
                      </label>
                      <input
                        id={`item-sku-${index}`}
                        className="field-input"
                        type="text"
                        value={item.sku}
                        onChange={(event) => updateItem(index, 'sku', event.target.value)}
                        placeholder="SKU-VALVE-01"
                        aria-invalid={fieldErrors[`items.${index}.sku`] ? 'true' : undefined}
                      />
                      {fieldErrors[`items.${index}.sku`] && (
                        <p className="field-error">{fieldErrors[`items.${index}.sku`]}</p>
                      )}
                    </div>

                    <div className="field">
                      <label className="field-label" htmlFor={`item-name-${index}`}>
                        Name
                      </label>
                      <input
                        id={`item-name-${index}`}
                        className="field-input"
                        type="text"
                        value={item.name}
                        onChange={(event) => updateItem(index, 'name', event.target.value)}
                        placeholder="Industrial gate valve"
                        aria-invalid={fieldErrors[`items.${index}.name`] ? 'true' : undefined}
                      />
                      {fieldErrors[`items.${index}.name`] && (
                        <p className="field-error">{fieldErrors[`items.${index}.name`]}</p>
                      )}
                    </div>

                    <div className="field">
                      <label className="field-label" htmlFor={`item-qty-${index}`}>
                        Quantity
                      </label>
                      <input
                        id={`item-qty-${index}`}
                        className="field-input"
                        type="number"
                        min="1"
                        step="1"
                        value={item.orderedQty}
                        onChange={(event) =>
                          updateItem(index, 'orderedQty', event.target.value)
                        }
                        aria-invalid={
                          fieldErrors[`items.${index}.orderedQty`] ? 'true' : undefined
                        }
                      />
                      {fieldErrors[`items.${index}.orderedQty`] && (
                        <p className="field-error">
                          {fieldErrors[`items.${index}.orderedQty`]}
                        </p>
                      )}
                    </div>

                    <div className="field">
                      <label className="field-label" htmlFor={`item-price-${index}`}>
                        Unit price (USD)
                      </label>
                      <input
                        id={`item-price-${index}`}
                        className="field-input"
                        type="number"
                        min="0"
                        step="0.01"
                        value={item.unitPrice}
                        onChange={(event) =>
                          updateItem(index, 'unitPrice', event.target.value)
                        }
                        placeholder="10.00"
                        aria-invalid={
                          fieldErrors[`items.${index}.unitPrice`] ? 'true' : undefined
                        }
                      />
                      {fieldErrors[`items.${index}.unitPrice`] && (
                        <p className="field-error">
                          {fieldErrors[`items.${index}.unitPrice`]}
                        </p>
                      )}
                    </div>
                  </div>

                  {form.items.length > 1 && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => removeItem(index)}
                    >
                      Remove line
                    </button>
                  )}
                </fieldset>
              ))}

              <div className="form-actions">
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={addItem}
                >
                  Add line item
                </button>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={submitting}
                  aria-busy={submitting}
                >
                  {submitting ? 'Creating…' : 'Create purchase order'}
                </button>
              </div>
            </form>
          </section>
        )}

        {loading && <ChartSkeleton />}

        {!loading && !loadError && shipments.length > 0 && (
          <section className="exposure-chart" aria-labelledby="exposure-chart-title">
            <div className="exposure-chart-head">
              <h2 className="exposure-chart-title" id="exposure-chart-title">
                <BarChart3 aria-hidden="true" />
                Open exposure by supplier
              </h2>
              <p className="exposure-chart-sub">
                Disputed shipments only · {formatMoney(stats.openExposureCents)} open
              </p>
            </div>

            {exposureBySupplier.length === 0 ? (
              <p className="exposure-chart-empty">
                No open exposure — every dispute on these shipments is resolved.
              </p>
            ) : (
              <div className="chart-bars">
                {exposureBySupplier.map((row) => (
                  <div className="chart-row" key={row.label}>
                    <span className="chart-label" title={row.label}>
                      {row.label}
                    </span>
                    <span className="chart-track">
                      <span
                        className="chart-bar"
                        style={{
                          width: `${Math.max(
                            4,
                            Math.round((row.cents / maxSupplierExposure) * 100)
                          )}%`,
                        }}
                      />
                    </span>
                    <span className="chart-value">{formatMoney(row.cents)}</span>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        <div className="table-tools">
          <div className="filter-bar" role="group" aria-label="Filter shipments by status">
            {FILTERS.map((value) => (
              <button
                key={value}
                type="button"
                className="filter-pill"
                aria-pressed={filter === value}
                onClick={() => setFilter(value)}
              >
                {value === 'all' ? 'All' : STATUS_LABELS[value]}
              </button>
            ))}
          </div>

          <label className="search-field">
            <Search aria-hidden="true" />
            <span className="visually-hidden">Search shipments</span>
            <input
              className="field-input"
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search PO or supplier"
            />
          </label>

          <label className="sort-field">
            <ArrowDownUp aria-hidden="true" />
            <span>Sort</span>
            <select
              value={sort}
              onChange={(event) => setSort(event.target.value)}
              aria-label="Sort shipments"
            >
              {SORT_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
        </div>

        {loading && (
          <p className="visually-hidden" role="status" aria-live="polite">
            Loading shipments…
          </p>
        )}

        {!loading && loadError && (
          <div className="alert alert-error" role="alert">
            Could not load shipments: {loadError.message}
            <div className="alert-actions">
              <button type="button" className="btn btn-secondary btn-sm" onClick={loadShipments}>
                Try again
              </button>
            </div>
          </div>
        )}

        {!loading && !loadError && visibleShipments.length === 0 && (
          <div className="card state-card">
            <h2>No shipments to show</h2>
            <p className="card-text">
              {search.trim()
                ? `No PO number or supplier matches “${search.trim()}”.`
                : filter !== 'all'
                  ? 'No shipment matches this status filter.'
                  : canCreate
                    ? 'Create your first purchase order to start a hash-chained shipment record.'
                    : 'Shipments assigned to you will appear here.'}
            </p>
            {(filter !== 'all' || search.trim()) && (
              <div className="alert-actions">
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => {
                    setFilter('all');
                    setSearch('');
                  }}
                >
                  Show all
                </button>
              </div>
            )}
          </div>
        )}

        {!loading && !loadError && reconciliation.visible && (
          <section
            className="recon-banner recon-banner--compact"
            role="alert"
            aria-labelledby="reconciliation-title"
          >
            <span className="recon-banner-icon" aria-hidden="true">
              <TriangleAlert />
            </span>
            <p className="recon-banner-text" id="reconciliation-title">
              <strong>
                {reconciliation.count} active{' '}
                {reconciliation.count === 1 ? 'discrepancy' : 'discrepancies'}
              </strong>{' '}
              awaiting resolution
              {reconciliation.affectedUnits > 0 && (
                <>
                  {' '}
                  · {reconciliation.affectedUnits}{' '}
                  {reconciliation.affectedUnits === 1 ? 'unit' : 'units'} missing or damaged
                </>
              )}
            </p>
            <button
              type="button"
              className="btn btn-secondary btn-sm recon-banner-action"
              onClick={() => setFilter('disputed')}
            >
              Show disputed
            </button>
          </section>
        )}

        {loading && <TableSkeleton />}

        {!loading && !loadError && visibleShipments.length > 0 && (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">PO number</th>
                  <th scope="col">Supplier</th>
                  <th scope="col">Date</th>
                  <th scope="col">Status</th>
                  <th scope="col">Severity</th>
                  <th scope="col">Exposure</th>
                  <th scope="col">Days open</th>
                  <th scope="col">
                    <span className="visually-hidden">Open</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {visibleShipments.map((shipment) => {
                  const units = severityUnits(shipment);
                  const open = daysOpen(shipment);

                  return (
                    <tr key={shipment._id}>
                      <td>
                        <Link
                          className="table-link po-number"
                          to={`/shipments/${shipment._id}`}
                        >
                          {shipment.poNumber}
                        </Link>
                      </td>
                      <td>{supplierLabel(shipment)}</td>
                      <td className="table-date">{formatDate(shipment.createdAt)}</td>
                      <td>
                        <span
                          className={`badge ${
                            STATUS_BADGES[shipment.status] || 'badge-neutral'
                          }`}
                        >
                          {STATUS_LABELS[shipment.status] || shipment.status}
                        </span>
                      </td>
                      <td>
                        <span
                          className={`severity ${
                            units === 0
                              ? 'severity--none'
                              : units >= 20
                                ? 'severity--high'
                                : ''
                          }`}
                        >
                          {units === 0 ? 'None' : `${units} units`}
                        </span>
                      </td>
                      <td className="num">
                        {formatMoney(shipment.financialExposureCents)}
                      </td>
                      <td
                        className={`days-open ${
                          open === null ? 'days-open--closed' : ''
                        }`}
                      >
                        {open === null ? '—' : `${open}d`}
                      </td>
                      <td>
                        <Link
                          className="btn btn-secondary btn-sm"
                          to={`/shipments/${shipment._id}`}
                        >
                          Open
                        </Link>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
