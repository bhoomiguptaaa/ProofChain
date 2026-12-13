import { useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { ClipboardList, KeyRound, ShieldCheck, Truck, Warehouse } from 'lucide-react';

import { useAuth } from '../app/AuthContext';

const DEMO_PASSWORD = 'DemoPassword123!';

/** The four seeded accounts; the seeder documents the same password. */
const DEMO_ROLES = [
  {
    label: 'Procurement',
    email: 'procurement@proofchain.local',
    icon: ClipboardList,
  },
  {
    label: 'Warehouse',
    email: 'warehouse@proofchain.local',
    icon: Warehouse,
  },
  {
    label: 'Supplier',
    email: 'supplier@proofchain.local',
    icon: Truck,
  },
  {
    label: 'Admin',
    email: 'admin@proofchain.local',
    icon: ShieldCheck,
  },
];

export default function Login() {
  const { user, login } = useAuth();
  const [form, setForm] = useState({ email: '', password: '' });
  const [error, setError] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [quickEmail, setQuickEmail] = useState(null);

  if (user) {
    return <Navigate to="/dashboard" replace />;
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

  /**
   * One-click demo: fill the inputs first (so a failure leaves the credentials
   * visible and re-submittable), then sign in with the seeded password.
   */
  async function handleQuickLogin(email) {
    setError(null);
    setForm({ email, password: DEMO_PASSWORD });
    setQuickEmail(email);
    setSubmitting(true);

    try {
      await login({ email, password: DEMO_PASSWORD });
    } catch (failure) {
      setError(failure);
    } finally {
      setSubmitting(false);
      setQuickEmail(null);
    }
  }

  const details = (error && error.details) || {};

  return (
    <div className="page">
      <div className="container">
        <div className="card auth-card">
          <h1>Log in</h1>
          <p className="auth-lead">Access your ProofChain dashboard.</p>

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

          <section className="demo-login" aria-labelledby="demo-login-title">
            <div>
              <p className="demo-login-head" id="demo-login-title">
                <KeyRound aria-hidden="true" />
                Quick demo login
              </p>
              <p className="demo-login-text">
                One click signs you in with a seeded account. Every demo password is{' '}
                <code>{DEMO_PASSWORD}</code>.
              </p>
            </div>

            <div className="demo-login-grid">
              {DEMO_ROLES.map((demo) => {
                const Icon = demo.icon;

                return (
                  <button
                    key={demo.email}
                    type="button"
                    className="demo-role-btn"
                    onClick={() => handleQuickLogin(demo.email)}
                    disabled={submitting}
                    aria-busy={quickEmail === demo.email}
                  >
                    <span className="demo-role-label">
                      <Icon aria-hidden="true" />
                      {quickEmail === demo.email ? 'Signing in…' : demo.label}
                    </span>
                    <span className="demo-role-email" title={demo.email}>
                      {demo.email.split('@')[0]}@
                      {/* Break after the @ so a long address wraps at a readable
                          point instead of mid-word. */}
                      <wbr />
                      {demo.email.split('@')[1]}
                    </span>
                  </button>
                );
              })}
            </div>

            <p className="demo-login-note">
              Accounts and sample shipments come from the demo seeder
              (<code>server/src/scripts/seedDemo.js</code>).
            </p>
          </section>

          <p className="auth-meta">
            New to ProofChain? <Link to="/register">Create an account</Link>
          </p>
        </div>
      </div>
    </div>
  );
}
