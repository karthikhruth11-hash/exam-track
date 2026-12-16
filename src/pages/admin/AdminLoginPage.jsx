import { useState } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '@/hooks/useAuth';
import { SecurityAuditLogger } from '@/security/SecurityAuditLogger';
import { signInStaffWithEmail } from '@/services/authService';
import { validateLoginForm } from '@/utils/validators';

/**
 * Dedicated administrator and teacher sign-in page enforcing staff role verification.
 */
export function AdminLoginPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const {
    loading: authLoading,
    isAuthenticated,
    role,
    refreshProfile,
    sessionNotice,
    clearSessionNotice,
  } = useAuth();

  const [formValues, setFormValues] = useState({ email: '', password: '' });
  const [fieldErrors, setFieldErrors] = useState({});
  const [serverError, setServerError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [showPassword, setShowPassword] = useState(false);

  const redirectTo = location.state?.from;

  if (!authLoading && isAuthenticated) {
    if (role === 'super_admin' || role === 'admin' || role === 'teacher') {
      return <Navigate to={redirectTo || '/admin'} replace />;
    }
    return <Navigate to="/student" replace />;
  }

  function handleChange(event) {
    const { name, value } = event.target;
    setFormValues((prev) => ({ ...prev, [name]: value }));
    if (fieldErrors[name]) {
      setFieldErrors((prev) => ({ ...prev, [name]: '' }));
    }
    if (serverError) {
      setServerError('');
    }
    if (sessionNotice) {
      clearSessionNotice();
    }
  }

  async function handleSubmit(event) {
    event.preventDefault();
    setServerError('');
    if (sessionNotice) {
      clearSessionNotice();
    }

    const validation = validateLoginForm(formValues, 'Staff Email or Faculty ID');
    if (!validation.isValid) {
      setFieldErrors(validation.errors);
      return;
    }

    setSubmitting(true);
    try {
      await signInStaffWithEmail(formValues);
      await refreshProfile();
      navigate(redirectTo || '/admin', { replace: true });
    } catch (error) {
      SecurityAuditLogger.reportAuthFailureIncident({
        identifier: formValues.email,
        portal: 'admin',
        details: { error: error.message || 'Administrative sign in failed' },
      });
      setServerError(error.message || 'Administrative sign in failed.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="row justify-content-center">
      <div className="col-12 col-md-8 col-lg-5">
        <section className="surface-card p-4 p-md-5">
          <div className="text-center mb-4">
            <div className="icon-tile icon-tile-slate mx-auto mb-3">
              <i className="bi bi-person-workspace" aria-hidden="true" />
            </div>
            <span className="badge rounded-pill bg-primary-subtle text-primary-emphasis px-3 py-1 mb-2">
              Authorized Staff Only
            </span>
            <h1 className="h4 fw-bold mb-1">Administrator &amp; Teacher Login</h1>
            <p className="text-secondary small mb-0">
              Sign in with your verified administrator or teacher account.
            </p>
          </div>

          {sessionNotice ? (
            <div className="alert alert-warning d-flex align-items-start gap-2" role="alert">
              <i className="bi bi-shield-exclamation mt-1" aria-hidden="true" />
              <div>{sessionNotice}</div>
            </div>
          ) : null}

          {serverError ? (
            <div className="alert alert-danger d-flex align-items-start gap-2" role="alert">
              <i className="bi bi-shield-x mt-1" aria-hidden="true" />
              <div>{serverError}</div>
            </div>
          ) : null}

          <form onSubmit={handleSubmit} noValidate>
            <div className="mb-3">
              <label htmlFor="adminEmail" className="form-label fw-semibold">
                Staff Email or Faculty ID
              </label>
              <input
                id="adminEmail"
                name="email"
                type="text"
                className={`form-control ${fieldErrors.email ? 'is-invalid' : ''}`}
                placeholder="admin@college.edu or FAC2026"
                value={formValues.email}
                onChange={handleChange}
                autoComplete="username"
                disabled={submitting}
                required
              />
              {fieldErrors.email ? (
                <div className="invalid-feedback">{fieldErrors.email}</div>
              ) : null}
            </div>

            <div className="mb-4">
              <div className="d-flex justify-content-between align-items-center mb-1">
                <label htmlFor="adminPassword" className="form-label fw-semibold mb-0">
                  Password
                </label>
                <Link
                  to="/forgot-password?portal=admin"
                  className="small text-decoration-none fw-semibold"
                >
                  Forgot password?
                </Link>
              </div>
              <div className="input-group has-validation">
                <input
                  id="adminPassword"
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  className={`form-control ${fieldErrors.password ? 'is-invalid' : ''}`}
                  placeholder="Enter staff password"
                  value={formValues.password}
                  onChange={handleChange}
                  autoComplete="current-password"
                  disabled={submitting}
                  required
                />
                <button
                  type="button"
                  className="btn btn-outline-secondary"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                >
                  <i className={`bi ${showPassword ? 'bi-eye-slash' : 'bi-eye'}`} />
                </button>
                {fieldErrors.password ? (
                  <div className="invalid-feedback">{fieldErrors.password}</div>
                ) : null}
              </div>
            </div>

            <div className="d-grid">
              <button
                type="submit"
                className="btn btn-primary btn-lg fw-semibold"
                disabled={submitting}
              >
                {submitting ? (
                  <>
                    <span
                      className="spinner-border spinner-border-sm me-2"
                      role="status"
                      aria-hidden="true"
                    />
                    Verifying Staff Access...
                  </>
                ) : (
                  <>
                    <i className="bi bi-shield-check me-2" aria-hidden="true" />
                    Sign In to Admin Dashboard
                  </>
                )}
              </button>
            </div>
          </form>

          <hr className="my-4" />
          <div className="text-center text-secondary small d-flex flex-column gap-1">
            <div>
              Faculty or new administrator?{' '}
              <Link to="/admin/register" className="fw-semibold text-decoration-none">
                Request Faculty / Admin Approval
              </Link>
            </div>
            <div>
              Are you a student?{' '}
              <Link to="/login" className="fw-semibold text-decoration-none">
                Use Student Login
              </Link>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
