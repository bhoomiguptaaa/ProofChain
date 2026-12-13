import { useState } from 'react';
import { Link, Navigate } from 'react-router-dom';

import { useAuth } from '../app/AuthContext';

export default function Login() {
  const { user, login } = useAuth();
  const [form, setForm] = useState({ email: '', password: '' });
  const [error, setError] = useState(null);
  const [submitting, setSubmitting] = useState(false);

  if (user) {
    return <Navigate to={user.role === 'admin' ? '/admin' : '/dashboard'} replace />;
  }

  function update(field) {
    return (event) => {
      const { value } = event.target;
      setForm((current) => ({ ...current, [field]: value }));
    };
  }

  async function handleSubmit(event) {
    event.preventDefault();
    setError(null);
    setSubmitting(true);

    try {
      await login({ email: form.email, password: form.password });
    } catch (failure) {
      setError(failure);
    } finally {
      setSubmitting(false);
    }
  }

  const details = (error && error.details) || {};

  return (
    <div className="page">
      <div className="container">
        <div className="card auth-card">
          <h1>Log in</h1>
          <p className="auth-lead">
            Access your ProofChain dashboard.
          </p>

          <form className="form" onSubmit={handleSubmit} noValidate>
            {error && (
              <div className="alert alert-error" role="alert">
                {error.message || 'Something went wrong. Please try again.'}
              </div>
            )}

            <div className="field">
              <label className="field-label" htmlFor="login-email">
                Email
              </label>
              <input
                id="login-email"
                className="field-input"
                type="email"
                name="email"
                autoComplete="email"
                required
                value={form.email}
                onChange={update('email')}
                aria-invalid={details.email ? 'true' : undefined}
                aria-describedby={details.email ? 'login-email-error' : undefined}
              />
              {details.email && (
                <p className="field-error" id="login-email-error">
                  {details.email}
                </p>
              )}
            </div>

            <div className="field">
              <label className="field-label" htmlFor="login-password">
                Password
              </label>
              <input
                id="login-password"
                className="field-input"
                type="password"
                name="password"
                autoComplete="current-password"
                required
                value={form.password}
                onChange={update('password')}
                aria-invalid={details.password ? 'true' : undefined}
                aria-describedby={details.password ? 'login-password-error' : undefined}
              />
              {details.password && (
                <p className="field-error" id="login-password-error">
                  {details.password}
                </p>
              )}
            </div>

            <div className="form-actions">
              <button
                className="btn btn-primary"
                type="submit"
                disabled={submitting}
                aria-busy={submitting}
              >
                {submitting ? 'Logging in…' : 'Log in'}
              </button>
            </div>
          </form>

          <p className="auth-meta">
            New to ProofChain? <Link to="/register">Create an account</Link>
          </p>
        </div>
      </div>
    </div>
  );
}
