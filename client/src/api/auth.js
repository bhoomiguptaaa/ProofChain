import api from './client';

/** Current session profile; rejects with status 401 when signed out. */
export async function getMe() {
  const { data } = await api.get('/auth/me');
  return data.user;
}

/** Creates an account and starts a session; resolves to the new user. */
export async function register(credentials) {
  const { data } = await api.post('/auth/register', credentials);
  return data.user;
}

/** Starts a session; resolves to the signed-in user. */
export async function login(credentials) {
  const { data } = await api.post('/auth/login', credentials);
  return data.user;
}

/** Clears the session cookie. */
export async function logout() {
  await api.post('/auth/logout');
}
