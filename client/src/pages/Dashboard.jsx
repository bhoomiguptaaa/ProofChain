import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';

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

const EMPTY_ITEM = { sku: '', name: '', orderedQty: '1', unitPrice: '' };

const currency = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
});

function formatMoney(cents) {
  return currency.format((Number(cents) || 0) / 100);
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

export default function Dashboard() {
  const { user } = useAuth();
  const canCreate = user && (user.role === 'procurement' || user.role === 'admin');

  const [shipments, setShipments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [filter, setFilter] = useState('all');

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

  function supplierLabel(shipment) {
    const known = supplierNames.get(String(shipment.supplier));

    if (known) {
      return known;
    }

    if (user && String(shipment.supplier) === String(user._id)) {
      return user.name;
    }

    // The list endpoint returns a supplier id, not a name; show a short
    // reference rather than pretending to know it.
    return `Supplier ${String(shipment.supplier).slice(-6)}`;
  }

  const stats = useMemo(
    () => ({
      total: shipments.length,
      disputed: shipments.filter((shipment) => shipment.status === 'disputed').length,
      clean: shipments.filter((shipment) => shipment.status === 'received').length,
      exposure: shipments.reduce(
        (sum, shipment) => sum + (Number(shipment.financialExposureCents) || 0),
        0
      ),
    }),
    [shipments]
  );

  /**
   * Roll-up for the reconciliation banner: what is still unresolved, how many
   * units are affected, and how much money is at risk. `target` is the shipment
   * the banner's button jumps to - the first active dispute, or the shipment
   * carrying the most exposure when nothing is flagged as disputed.
   */
  const reconciliation = useMemo(() => {
    const disputed = shipments.filter((shipment) => shipment.status === 'disputed');

    const disputedExposure = disputed.reduce(
      (sum, shipment) => sum + (Number(shipment.financialExposureCents) || 0),
      0
    );

    const totalExposure = shipments.reduce(
      (sum, shipment) => sum + (Number(shipment.financialExposureCents) || 0),
      0
    );

    const affectedUnits = disputed.reduce(
      (sum, shipment) =>
        sum +
        (Array.isArray(shipment.items) ? shipment.items : []).reduce(
          (itemSum, item) =>
            itemSum + (Number(item.missingQty) || 0) + (Number(item.damagedQty) || 0),
          0
        ),
      0
    );

    const target =
      disputed[0] ||
      shipments.find((shipment) => (Number(shipment.financialExposureCents) || 0) > 0) ||
      null;

    return {
      count: disputed.length,
      affectedUnits,
      exposure: disputed.length > 0 ? disputedExposure : totalExposure,
      target,
      visible: disputed.length > 0 || totalExposure > 0,
    };
  }, [shipments]);

  const visibleShipments = useMemo(
    () =>
      filter === 'all'
        ? shipments
        : shipments.filter((shipment) => shipment.status === filter),
    [shipments, filter]
  );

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

        <div className="stat-grid">
          <div className="stat-card">
            <span className="stat-label">Total shipments</span>
            <span className="stat-value">{stats.total}</span>
          </div>
          <div className="stat-card stat-card--warning">
            <span className="stat-label">Active disputes</span>
            <span className="stat-value">{stats.disputed}</span>
          </div>
          <div className="stat-card stat-card--success">
            <span className="stat-label">Clean deliveries</span>
            <span className="stat-value">{stats.clean}</span>
          </div>
          <div className="stat-card">
            <span className="stat-label">Total financial exposure</span>
            <span className="stat-value">{formatMoney(stats.exposure)}</span>
          </div>
        </div>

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

        {loading && (
          <div className="page-loading" role="status" aria-live="polite">
            <span className="spinner" aria-hidden="true" />
            Loading shipments…
          </div>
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
              {filter === 'all'
                ? canCreate
                  ? 'Create your first purchase order to start a hash-chained shipment record.'
                  : 'Shipments assigned to you will appear here.'
                : 'No shipment matches this status filter.'}
            </p>
            {filter !== 'all' && (
              <div className="alert-actions">
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setFilter('all')}
                >
                  Show all
                </button>
              </div>
            )}
          </div>
        )}

        {!loading && !loadError && reconciliation.visible && (
          <section
            className="recon-banner"
            role="alert"
            aria-labelledby="reconciliation-title"
          >
            <div className="recon-main">
              <p className="eyebrow">Reconciliation alert</p>
              <h2 className="recon-title" id="reconciliation-title">
                {reconciliation.count > 0
                  ? `${reconciliation.count} active ${
                      reconciliation.count === 1 ? 'discrepancy' : 'discrepancies'
                    } awaiting resolution`
                  : 'Money is tied up in unreconciled shipments'}
              </h2>
              <p className="recon-text">
                {reconciliation.count > 0
                  ? `${reconciliation.affectedUnits} ${
                      reconciliation.affectedUnits === 1 ? 'unit is' : 'units are'
                    } missing or damaged across these deliveries. Resolve each dispute to release the exposure.`
                  : 'No shipment is currently flagged as disputed, but exposure is still recorded against the deliveries below.'}
              </p>
            </div>

            <dl className="recon-stats">
              <div>
                <dt>Active disputes</dt>
                <dd>{reconciliation.count}</dd>
              </div>
              <div>
                <dt>Missing / damaged</dt>
                <dd>{reconciliation.affectedUnits} units</dd>
              </div>
              <div>
                <dt>Financial exposure</dt>
                <dd>{formatMoney(reconciliation.exposure)}</dd>
              </div>
            </dl>

            {reconciliation.target && (
              <Link
                className="btn btn-primary recon-action"
                to={`/shipments/${reconciliation.target._id}`}
              >
                Review {reconciliation.target.poNumber}
              </Link>
            )}
          </section>
        )}

        {!loading && !loadError && visibleShipments.length > 0 && (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">PO number</th>
                  <th scope="col">Supplier</th>
                  <th scope="col">Status</th>
                  <th scope="col">Items</th>
                  <th scope="col">Financial exposure</th>
                  <th scope="col">
                    <span className="visually-hidden">Open</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {visibleShipments.map((shipment) => (
                  <tr key={shipment._id}>
                    <td>
                      <Link className="table-link" to={`/shipments/${shipment._id}`}>
                        {shipment.poNumber}
                      </Link>
                    </td>
                    <td>{supplierLabel(shipment)}</td>
                    <td>
                      <span
                        className={`badge ${
                          STATUS_BADGES[shipment.status] || 'badge-neutral'
                        }`}
                      >
                        {STATUS_LABELS[shipment.status] || shipment.status}
                      </span>
                    </td>
                    <td>{Array.isArray(shipment.items) ? shipment.items.length : 0}</td>
                    <td className="num">{formatMoney(shipment.financialExposureCents)}</td>
                    <td>
                      <Link
                        className="btn btn-secondary btn-sm"
                        to={`/shipments/${shipment._id}`}
                      >
                        Open
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
