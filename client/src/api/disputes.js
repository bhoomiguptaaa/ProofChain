import api from './client';

export async function listDisputes(params = {}) {
  const { data } = await api.get('/disputes', { params });
  return data.disputes;
}

export async function getDispute(id) {
  const { data } = await api.get(`/disputes/${id}`);
  return data.dispute;
}

export async function addDisputeComment(id, message) {
  const { data } = await api.post(`/disputes/${id}/comments`, { message });
  return data.dispute;
}

/**
 * Status change, plus the optional resolution detail the server records when
 * the new status is `resolved`. Omitted keys are left out of the request so a
 * plain status change stays a plain status change.
 */
export async function updateDisputeStatus(
  id,
  { status, note, resolutionOutcome, resolutionAmount, resolvedAmountCents } = {}
) {
  const payload = { status };

  if (note !== undefined) {
    payload.note = note;
  }

  if (resolutionOutcome !== undefined) {
    payload.resolutionOutcome = resolutionOutcome;
  }

  if (resolutionAmount !== undefined) {
    payload.resolutionAmount = resolutionAmount;
  } else if (resolvedAmountCents !== undefined) {
    payload.resolvedAmountCents = resolvedAmountCents;
  }

  const { data } = await api.patch(`/disputes/${id}/status`, payload);
  return data.dispute;
}
