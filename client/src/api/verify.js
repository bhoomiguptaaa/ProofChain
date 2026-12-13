import api from './client';

/**
 * Public proof lookup. No session is needed; the token is the only credential.
 * Rejects with status 404 when the token is unknown.
 */
export async function verifyPublicToken(token) {
  const { data } = await api.get(`/verify/${encodeURIComponent(token)}`);
  return data;
}
