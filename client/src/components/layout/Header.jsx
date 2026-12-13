import { Link, NavLink, useNavigate } from 'react-router-dom';
import {
  BadgeCheck,
  Home,
  LogIn,
  LogOut,
  PackageCheck,
  ShieldCheck,
  User,
  UserPlus,
} from 'lucide-react';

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
            <ShieldCheck strokeWidth={2.2} />
          </span>
          <span className="brand-wordmark">ProofChain</span>
        </Link>

        <nav className="site-nav" aria-label="Main navigation">
          <ul className="nav-list">
            <li>
              <NavLink to="/" end className={navClass}>
                <Home aria-hidden="true" />
                Home
              </NavLink>
            </li>
            <li>
              <NavLink to="/verify" className={navClass}>
                <BadgeCheck aria-hidden="true" />
                Verify proof
              </NavLink>
            </li>
            {!loading && user && (
              <li>
                <NavLink to="/dashboard" className={navClass}>
                  <PackageCheck aria-hidden="true" />
                  Shipments
                </NavLink>
              </li>
            )}
          </ul>

          <div className="nav-actions">
            {!loading && !user && (
              <>
                <NavLink to="/login" className={navClass}>
                  <LogIn aria-hidden="true" />
                  Log in
                </NavLink>
                <Link to="/register" className="btn btn-primary btn-sm">
                  <UserPlus aria-hidden="true" />
                  Create account
                </Link>
              </>
            )}

            {!loading && user && (
              <>
                <span className="nav-user">
                  <User aria-hidden="true" />
                  {user.name}
                </span>
                <span className="badge badge-neutral role-badge">{user.role}</span>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={handleLogout}
                >
                  <LogOut aria-hidden="true" />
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
