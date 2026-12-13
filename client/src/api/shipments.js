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
