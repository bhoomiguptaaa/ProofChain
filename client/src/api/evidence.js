import api from './client';

export async function listEvidence(shipmentId) {
  const { data } = await api.get(`/shipments/${shipmentId}/evidence`);
  return data.evidence;
}

/**
 * Uploads one file. The Content-Type header is deliberately left unset so the
 * browser adds the multipart boundary itself.
 */
export async function uploadEvidence(shipmentId, file, caption = '') {
  const form = new FormData();
  form.append('file', file);

  if (caption) {
    form.append('caption', caption);
  }

  const { data } = await api.post(`/shipments/${shipmentId}/evidence`, form);
  return data.evidence;
}

/** Same-origin download link; cookies authenticate the request. */
export function getEvidenceDownloadUrl(evidenceId) {
  return `/api/evidence/${evidenceId}/download`;
}
