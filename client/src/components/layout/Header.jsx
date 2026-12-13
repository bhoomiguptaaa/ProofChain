import { Link, NavLink, useNavigate } from 'react-router-dom';

import { useAuth } from '../../app/AuthContext';

function navClass({ isActive }) {
  return isActive ? 'nav-link is-active' : 'nav-link';
}

export default function Header() {
  const { user, loading, logout } = useAuth();
  const navigate = useNavigate();

  async function handleLogout() {
    try {
      await logout();
    } catch {
      // The local session is cleared regardless; a failed sign-out must not
      // leave the visitor stuck on a page that still looks authenticated.
    }

    navigate('/', { replace: true });
  }

  return (
    <header className="site-header">
      <div className="container header-inner">
        <Link to="/" className="brand">
          <span className="brand-mark" aria-hidden="true">
            PC
          </span>
          ProofChain
        </Link>

        <nav className="site-nav" aria-label="Main navigation">
          <ul className="nav-list">
            <li>
              <NavLink to="/" end className={navClass}>
                Home
              </NavLink>
            </li>
            {!loading && user && (
              <li>
                <NavLink to="/dashboard" className={navClass}>
                  Dashboard
                </NavLink>
              </li>
            )}
            {!loading && user && user.role === 'admin' && (
              <li>
                <NavLink to="/admin" className={navClass}>
                  Admin
                </NavLink>
              </li>
            )}
          </ul>

          <div className="nav-actions">
            {!loading && !user && (
              <>
                <NavLink to="/login" className={navClass}>
                  Log in
                </NavLink>
                <Link to="/register" className="btn btn-primary btn-sm">
                  Create account
                </Link>
              </>
            )}

            {!loading && user && (
              <>
                <span className="nav-user">Signed in as {user.name}</span>
                <button type="button" className="btn btn-secondary btn-sm" onClick={handleLogout}>
                  Log out
                </button>
              </>
            )}
          </div>
        </nav>
      </div>
    </header>
  );
}
