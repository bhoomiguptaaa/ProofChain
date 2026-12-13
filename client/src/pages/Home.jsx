import { Link } from 'react-router-dom';

import { useAuth } from '../app/AuthContext';

export default function Home() {
  const { user, loading } = useAuth();

  return (
    <div className="page">
      <div className="container">
        <section className="hero">
          <h1>ProofChain</h1>
          <p className="hero-lead">
            ProofChain is a web application built on a React front end and an Express + MongoDB
            API. It provides account registration, secure cookie-based sign-in, and protected
            dashboards for signed-in users and administrators.
          </p>

          <div className="cta-row">
            {!loading && !user && (
              <>
                <Link to="/register" className="btn btn-primary">
                  Create an account
                </Link>
                <Link to="/login" className="btn btn-secondary">
                  Log in
                </Link>
              </>
            )}

            {!loading && user && (
              <Link to="/dashboard" className="btn btn-primary">
                Go to your dashboard
              </Link>
            )}
          </div>
        </section>

        <section className="section">
          <h2 className="section-heading">Included in this build</h2>
          <div className="grid-3">
            <div className="card">
              <h3 className="card-title">Accounts</h3>
              <p className="card-text">
                Register with an email and password. Credentials are hashed with bcrypt and the
                session token stays in an HttpOnly cookie.
              </p>
            </div>
            <div className="card">
              <h3 className="card-title">User dashboard</h3>
              <p className="card-text">
                A protected area for signed-in users. This is a placeholder until the first
                feature lands.
              </p>
            </div>
            <div className="card">
              <h3 className="card-title">Admin dashboard</h3>
              <p className="card-text">
                A second protected area, reachable only by accounts with the admin role. Also a
                placeholder for now.
              </p>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
