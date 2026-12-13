import axios from 'axios';

const CSRF_COOKIE_NAME = 'proofchain_csrf';
const CSRF_HEADER_NAME = 'x-csrf-token';
const CSRF_ENDPOINT = '/auth/csrf-token';
const UNSAFE_METHODS = new Set(['post', 'put', 'patch', 'delete']);

const api = axios.create({
  baseURL: '/api',
  withCredentials: true,
});

function readCookie(name) {
  if (typeof document === 'undefined') {
    return undefined;
  }

  const entry = document.cookie
    .split('; ')
    .find((cookie) => cookie.startsWith(`${name}=`));

  return entry ? decodeURIComponent(entry.slice(name.length + 1)) : undefined;
}

// Shared across concurrent unsafe requests so a cold start fetches the token
// once instead of once per request. Cleared on failure so a later attempt can
// retry rather than being stuck with the rejected promise.
let tokenRequest = null;

function fetchToken() {
  if (!tokenRequest) {
    tokenRequest = api
      .get(CSRF_ENDPOINT)
      .then((response) => {
        const token = response.data && response.data.csrfToken;

        if (!token) {
          throw new Error('CSRF endpoint did not return a token');
        }

        return token;
      })
      .catch((error) => {
        tokenRequest = null;
        throw error;
      });
  }

  return tokenRequest;
}

async function csrfToken() {
  return readCookie(CSRF_COOKIE_NAME) || fetchToken();
}

function setHeader(headers, name, value) {
  if (headers && typeof headers.set === 'function') {
    headers.set(name, value);
  } else {
    headers[name] = value;
  }
}

api.interceptors.request.use(async (config) => {
  const method = String(config.method || 'get').toLowerCase();

  if (UNSAFE_METHODS.has(method)) {
    const token = await csrfToken();
    config.headers = config.headers || {};
    setHeader(config.headers, CSRF_HEADER_NAME, token);
  }

  return config;
});

// A failed CSRF bootstrap rejects inside the request interceptor, and Axios
// routes that rejection through this handler too. Without this set the already
// normalized object (which has no `.response`) would be normalized a second
// time, turning a real 401/404 into NETWORK_ERROR with a null status.
const normalizedErrors = new WeakSet();

// Every failure is rejected as the same plain shape, so callers never have to
// know whether an error came from the API, the proxy or the network.
api.interceptors.response.use(
  (response) => response,
  (error) => {
    if (error && normalizedErrors.has(error)) {
      return Promise.reject(error);
    }

    const response = error.response;
    const payload = response && response.data && response.data.error;

    const normalized = {
      message: (payload && payload.message) || error.message || 'Request failed',
      code: (payload && payload.code) || (response ? 'UNKNOWN_ERROR' : 'NETWORK_ERROR'),
      details: payload ? payload.details : undefined,
      status: response ? response.status : null,
    };

    normalizedErrors.add(normalized);

    return Promise.reject(normalized);
  }
);

export default api;
