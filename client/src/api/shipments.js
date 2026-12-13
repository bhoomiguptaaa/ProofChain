import api from './client';

/** Shipments the signed-in user may see (the server scopes suppliers). */
export async function listShipments(params = {}) {
  const { data } = await api.get('/shipments', { params });
  return data.shipments;
}

export async function getShipment(id) {
  const { data } = await api.get(`/shipments/${id}`);
  return data.shipment;
}

export async function createShipment(payload) {
  const { data } = await api.post('/shipments', payload);
  return data.shipment;
}

/** Returns `{ shipment, dispute? }`: a discrepancy auto-opens a dispute. */
export async function receiveShipment(id, payload) {
  const { data } = await api.post(`/shipments/${id}/receive`, payload);
  return data;
}

/**
 * The supplier's own shipped-quantity declaration, one line per SKU. Admins may
 * record it on any open shipment; suppliers only on their own (server-enforced).
 */
export async function recordSupplierClaim(id, items) {
  const { data } = await api.patch(`/shipments/${id}/supplier-claim`, { items });
  return data.shipment;
}

export async function getTimeline(id) {
  const { data } = await api.get(`/shipments/${id}/timeline`);
  return data.events;
}

export async function verifyShipment(id) {
  const { data } = await api.get(`/shipments/${id}/verify`);
  return data;
}

/** Supplier directory for the PO form (procurement/admin only). */
export async function listSuppliers() {
  const { data } = await api.get('/users', { params: { role: 'supplier' } });
  return data.users;
}

/** Same-origin download link; cookies authenticate the request. */
export function getReportPdfUrl(id) {
  return `/api/shipments/${id}/report.pdf`;
}

/** Same-origin download link for the HMAC-signed JSON receipt. */
export function getReceiptUrl(id) {
  return `/api/shipments/${id}/receipt`;
}

/**
 * Demo-only: corrupts one audit event without recomputing its hash, so the next
 * verification reports HASH_MISMATCH. Rejects with `code: 'DEMO_DISABLED'` in
 * production unless the operator explicitly enabled the endpoints.
 */
export async function demoTamperShipment(id, seq) {
  const body = seq === undefined ? {} : { seq };
  const { data } = await api.post(`/shipments/${id}/demo-tamper`, body);
  return data;
}

/** Demo-only: restores the payload a previous tamper replaced. */
export async function demoRestoreShipment(id) {
  const { data } = await api.post(`/shipments/${id}/demo-restore`);
  return data;
}
