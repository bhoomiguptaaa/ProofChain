import { Navigate, useLocation } from 'react-router-dom';

import { useAuth } from '../../app/AuthContext';

export function SessionLoading() {
  return (
    <div className="page-loading" role="status" aria-live="polite">
      <span className="spinner" aria-hidden="true" />
      Checking your session…
    </div>
  );
}

/** Requires any signed-in user; signed-out visitors go to the login page. */
export function ProtectedRoute({ children }) {
  const { user, loading } = useAuth();
  const location = useLocation();

  if (loading) {
    return <SessionLoading />;
  }

  if (!user) {
    return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  }

  return children;
}

/** Requires an admin; everyone else lands on the user dashboard. */
export function AdminRoute({ children }) {
  const { user, loading } = useAuth();

  if (loading) {
    return <SessionLoading />;
  }

  if (!user) {
    return <Navigate to="/login" replace />;
  }

  if (user.role !== 'admin') {
    return <Navigate to="/dashboard" replace />;
  }

  return children;
}
