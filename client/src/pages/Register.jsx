import { useState } from 'react';
import { Link, Navigate } from 'react-router-dom';

import { useAuth } from '../app/AuthContext';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function validate(form) {
  const errors = {};
  const name = form.name.trim();
  const email = form.email.trim();

  if (name.length < 2) {
    errors.name = 'Enter your name (at least 2 characters).';
  } else if (name.length > 100) {
    errors.name = 'Name must be at most 100 characters.';
  }

  if (!EMAIL_PATTERN.test(email)) {
    errors.email = 'Enter a valid email address.';
  }

  if (form.password.length < 8) {
    errors.password = 'Use at least 8 characters.';
  } else if (form.password.length > 128) {
    errors.password = 'Use at most 128 characters.';
  }

  return errors;
}

export default function Register() {
  const { user, register } = useAuth();
  const [form, setForm] = useState({ name: '', email: '', password: '' });
  const [fieldErrors, setFieldErrors] = useState({});
  const [error, setError] = useState(null);
  const [submitting, setSubmitting] = useState(false);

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

    const clientErrors = validate(form);
    setFieldErrors(clientErrors);

    if (Object.keys(clientErrors).length > 0) {
      return;
    }

    setSubmitting(true);

    try {
      await register({
        name: form.name.trim(),
        email: form.email.trim(),
        password: form.password,
      });
    } catch (failure) {
      setError(failure);
      setFieldErrors((failure && failure.details) || {});
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="page">
      <div className="container">
        <div className="card auth-card">
          <h1>Create an account</h1>
          <p className="auth-lead">
            Create a ProofChain account to sign in and reach your dashboard.
          </p>

          <form className="form" onSubmit={handleSubmit} noValidate>
            {error && (
              <div className="alert alert-error" role="alert">
                {error.status === 409
                  ? 'An account with this email already exists. Try logging in instead.'
                  : error.message || 'Something went wrong. Please try again.'}
              </div>
            )}

            <div className="field">
              <label className="field-label" htmlFor="register-name">
                Full name
              </label>
              <input
                id="register-name"
                className="field-input"
                type="text"
                name="name"
                autoComplete="name"
                required
                value={form.name}
                onChange={update('name')}
                aria-invalid={fieldErrors.name ? 'true' : undefined}
                aria-describedby={fieldErrors.name ? 'register-name-error' : undefined}
              />
              {fieldErrors.name && (
                <p className="field-error" id="register-name-error">
                  {fieldErrors.name}
                </p>
              )}
            </div>

            <div className="field">
              <label className="field-label" htmlFor="register-email">
                Email
              </label>
              <input
                id="register-email"
                className="field-input"
                type="email"
                name="email"
                autoComplete="email"
                required
                value={form.email}
                onChange={update('email')}
                aria-invalid={fieldErrors.email ? 'true' : undefined}
                aria-describedby={fieldErrors.email ? 'register-email-error' : undefined}
              />
              {fieldErrors.email && (
                <p className="field-error" id="register-email-error">
                  {fieldErrors.email}
                </p>
              )}
            </div>

            <div className="field">
              <label className="field-label" htmlFor="register-password">
                Password
              </label>
              <input
                id="register-password"
                className="field-input"
                type="password"
                name="password"
                autoComplete="new-password"
                minLength={8}
                required
                value={form.password}
                onChange={update('password')}
                aria-invalid={fieldErrors.password ? 'true' : undefined}
                aria-describedby={
                  fieldErrors.password ? 'register-password-error' : 'register-password-hint'
                }
              />
              <p className="field-hint" id="register-password-hint">
                At least 8 characters.
              </p>
              {fieldErrors.password && (
                <p className="field-error" id="register-password-error">
                  {fieldErrors.password}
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
                {submitting ? 'Creating account…' : 'Create account'}
              </button>
            </div>
          </form>

          <p className="auth-meta">
            Already have an account? <Link to="/login">Log in</Link>
          </p>
        </div>
      </div>
    </div>
  );
}
