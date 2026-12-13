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

export async function updateDisputeStatus(id, { status, note }) {
  const { data } = await api.patch(`/disputes/${id}/status`, { status, note });
  return data.dispute;
}
