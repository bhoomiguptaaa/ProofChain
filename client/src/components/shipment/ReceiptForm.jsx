import { useMemo, useState } from 'react';

import { receiveShipment } from '../../api/shipments';
import { formatMoney, lineExposureCents } from './helpers';

function initialRows(items) {
  return items.map((item) => ({
    sku: item.sku,
    name: item.name,
    orderedQty: item.orderedQty,
    unitPriceCents: item.unitPriceCents,
    receivedQty: String(item.orderedQty),
    damagedQty: '0',
  }));
}

function toCount(value) {
  const number = Number(value);

  return Number.isFinite(number) ? number : 0;
}

/**
 * Warehouse receipt entry. The preview uses the same reconciliation rule as the
 * server (missing = ordered - received, exposure = (missing + damaged) * price)
 * so what the user sees before submitting is what gets recorded.
 */
export default function ReceiptForm({ shipment, onReceived }) {
  const [rows, setRows] = useState(() => initialRows(shipment.items));
  const [note, setNote] = useState('');
  const [error, setError] = useState(null);
  const [submitting, setSubmitting] = useState(false);

  const preview = useMemo(
    () =>
      rows.map((row) => {
        const received = toCount(row.receivedQty);
        const damaged = toCount(row.damagedQty);
        const missing = Math.max(row.orderedQty - received, 0);

        return {
          ...row,
          received,
          damaged,
          missing,
          exposureCents: lineExposureCents({
            missingQty: missing,
            damagedQty: damaged,
            unitPriceCents: row.unitPriceCents,
          }),
        };
      }),
    [rows]
  );

  const totals = useMemo(
    () =>
      preview.reduce(
        (sum, row) => ({
          missing: sum.missing + row.missing,
          damaged: sum.damaged + row.damaged,
          exposureCents: sum.exposureCents + row.exposureCents,
        }),
        { missing: 0, damaged: 0, exposureCents: 0 }
      ),
    [preview]
  );

  function updateRow(index, field, value) {
    setRows((current) =>
      current.map((row, rowIndex) =>
        rowIndex === index ? { ...row, [field]: value } : row
      )
    );
  }

  /** Client-side guard; the server re-validates every value. */
  function validate() {
    const problems = [];

    preview.forEach((row) => {
      if (!Number.isInteger(row.received) || row.received < 0) {
        problems.push(`${row.sku}: received quantity must be a whole number of 0 or more.`);
      }

      if (!Number.isInteger(row.damaged) || row.damaged < 0) {
        problems.push(`${row.sku}: damaged quantity must be a whole number of 0 or more.`);
      }

      if (row.damaged > row.received) {
        problems.push(`${row.sku}: damaged quantity cannot exceed received quantity.`);
      }
    });

    return problems;
  }

  async function handleSubmit(event) {
    event.preventDefault();
    setError(null);

    const problems = validate();

    if (problems.length > 0) {
      setError({ message: problems[0] });
      return;
    }

    setSubmitting(true);

    try {
      const result = await receiveShipment(shipment._id, {
        items: preview.map((row) => ({
          sku: row.sku,
          receivedQty: row.received,
          damagedQty: row.damaged,
        })),
        ...(note.trim() ? { note: note.trim() } : {}),
      });

      setRows(initialRows(result.shipment.items));
      setNote('');
      onReceived(result);
    } catch (failure) {
      setError(failure);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="card receipt-card">
      <div className="section-heading-row">
        <div>
          <h2 className="card-title">Record receipt</h2>
          <p className="card-text">
            Count what actually arrived. Missing and damaged units open a dispute
            automatically and are snapshotted against the purchase order.
          </p>
        </div>
      </div>

      {error && (
        <div className="alert alert-error" role="alert">
          {error.message || 'Could not record this receipt.'}
          <div className="alert-actions">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setError(null)}
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      <form className="form" onSubmit={handleSubmit} noValidate>
        <div className="table-wrap receipt-table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">SKU</th>
                <th scope="col">Ordered</th>
                <th scope="col">Received</th>
                <th scope="col">Damaged</th>
                <th scope="col">Missing</th>
                <th scope="col">Exposure</th>
              </tr>
            </thead>
            <tbody>
              {preview.map((row, index) => (
                <tr key={row.sku}>
                  <td>
                    <span className="receipt-sku mono">{row.sku}</span>
                  </td>
                  <td className="num">{row.orderedQty}</td>
                  <td>
                    <input
                      className="field-input receipt-input"
                      type="number"
                      min="0"
                      step="1"
                      value={rows[index].receivedQty}
                      onChange={(event) =>
                        updateRow(index, 'receivedQty', event.target.value)
                      }
                      aria-label={`Received quantity for ${row.sku}`}
                    />
                  </td>
                  <td>
                    <input
                      className="field-input receipt-input"
                      type="number"
                      min="0"
                      step="1"
                      value={rows[index].damagedQty}
                      onChange={(event) =>
                        updateRow(index, 'damagedQty', event.target.value)
                      }
                      aria-label={`Damaged quantity for ${row.sku}`}
                    />
                  </td>
                  <td className="num">{row.missing}</td>
                  <td className="num">{formatMoney(row.exposureCents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <p className="receipt-totals">
          Preview: <strong>{totals.missing}</strong> missing ·{' '}
          <strong>{totals.damaged}</strong> damaged · exposure{' '}
          <strong>{formatMoney(totals.exposureCents)}</strong>
        </p>

        <div className="field">
          <label className="field-label" htmlFor="receipt-note">
            Receipt note (optional)
          </label>
          <textarea
            id="receipt-note"
            className="field-input receipt-note"
            rows="2"
            maxLength="1000"
            value={note}
            onChange={(event) => setNote(event.target.value)}
            placeholder="e.g. Two pallets arrived without outer packaging."
          />
        </div>

        <div className="form-actions">
          <button
            type="submit"
            className="btn btn-primary"
            disabled={submitting}
            aria-busy={submitting}
          >
            {submitting ? 'Recording…' : 'Record receipt'}
          </button>
        </div>
      </form>
    </section>
  );
}
