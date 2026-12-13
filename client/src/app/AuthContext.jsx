import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';

import {
  getMe,
  login as loginRequest,
  logout as logoutRequest,
  register as registerRequest,
} from '../api/auth';

const AuthContext = createContext(null);

/**
 * Owns the session. The cookie is httpOnly, so the only way to know who is
 * signed in is to ask the API; a 401 there means "signed out", not an error.
 */
export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;

    getMe()
      .then((profile) => {
        if (active) {
          setUser(profile);
        }
      })
      .catch(() => {
        // 401 is the normal signed-out case; any other failure leaves the
        // visitor treated as signed out rather than blocking the whole app.
        if (active) {
          setUser(null);
        }
      })
      .finally(() => {
        if (active) {
          setLoading(false);
        }
      });

    return () => {
      active = false;
    };
  }, []);

  const login = useCallback(async (credentials) => {
    const profile = await loginRequest(credentials);
    setUser(profile);
    return profile;
  }, []);

  const register = useCallback(async (details) => {
    const profile = await registerRequest(details);
    setUser(profile);
    return profile;
  }, []);

  const logout = useCallback(async () => {
    try {
      await logoutRequest();
    } finally {
      // Local state is cleared even if the request fails: the visitor asked to
      // sign out, and a stale session must not keep the UI looking signed in.
      setUser(null);
    }
  }, []);

  const refreshUser = useCallback(async () => {
    try {
      const profile = await getMe();
      setUser(profile);
      return profile;
    } catch (error) {
      if (error && error.status === 401) {
        setUser(null);
        return null;
      }
      throw error;
    }
  }, []);

  const value = useMemo(
    () => ({ user, loading, login, register, logout, refreshUser }),
    [user, loading, login, register, logout, refreshUser]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

/** Session state and actions. Must be used inside <AuthProvider>. */
export function useAuth() {
  const context = useContext(AuthContext);

  if (!context) {
    throw new Error('useAuth must be used inside an AuthProvider');
  }

  return context;
}
