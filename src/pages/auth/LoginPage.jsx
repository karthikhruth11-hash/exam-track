import { useRef, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '@/hooks/useAuth';
import { SecurityAuditLogger } from '@/security/SecurityAuditLogger';
import { signInWithEmail, signOutCurrentUser } from '@/services/authService';
import { validateLoginForm } from '@/utils/validators';

/**
 * Student (and general account) sign-in interface powered by Supabase Auth.
 */
export function LoginPage() {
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

  const submitLockRef = useRef(false);
  const [formValues, setFormValues] = useState({ email: '', password: '' });
  const [fieldErrors, setFieldErrors] = useState({});
  const [serverError, setServerError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [showPassword, setShowPassword] = useState(false);

  const redirectTo = location.state?.from;

  if (!authLoading && isAuthenticated) {
    if (role === 'super_admin' || role === 'admin' || role === 'teacher') {
      return <Navigate to={redirectTo?.startsWith('/admin') ? redirectTo : '/admin'} replace />;
    }
    if (role === 'student') {
      return <Navigate to={redirectTo && !redirectTo.startsWith('/admin') ? redirectTo : '/student'} replace />;
    }
    return <Navigate to="/" replace />;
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
    if (submitLockRef.current || submitting) {
      return;
    }

    setServerError('');
    if (sessionNotice) {
      clearSessionNotice();
    }

    const validation = validateLoginForm(formValues);
    if (!validation.isValid) {
      setFieldErrors(validation.errors);
      return;
    }

    submitLockRef.current = true;
    setSubmitting(true);
    try {
      const authResult = await signInWithEmail(formValues);
      if (authResult.role === 'pending_staff') {
        const status = authResult.staffProfile?.status || 'pending_approval';
        await signOutCurrentUser();
        throw new Error(
          status === 'rejected'
            ? 'Your faculty/admin registration was rejected by the primary administrator.'
            : status === 'suspended'
              ? 'Your faculty/admin account is suspended.'
              : 'Your faculty/admin account is Pending Approval by the primary administrator. Sign in at Admin Login once approved.',
        );
      }
      await refreshProfile();

      if (authResult.role === 'super_admin' || authResult.role === 'admin' || authResult.role === 'teacher') {
        navigate('/admin', { replace: true });
      } else if (authResult.role === 'student') {
        navigate(redirectTo && !redirectTo.startsWith('/admin') ? redirectTo : '/student', {
          replace: true,
        });
      } else {
        navigate('/', { replace: true });
      }
    } catch (error) {
      SecurityAuditLogger.reportAuthFailureIncident({
        identifier: formValues.email,
        portal: 'student',
        details: { error: error.message || 'Sign in failed' },
      });
      setServerError(error.message || 'Sign in failed. Please check your credentials.');
    } finally {
      setSubmitting(false);
      submitLockRef.current = false;
    }
  }

  return (
    <div className="row justify-content-center">
      <div className="col-12 col-md-8 col-lg-5">
        <section className="surface-card p-4 p-md-5">
          <div className="text-center mb-4">
            <div className="icon-tile icon-tile-primary mx-auto mb-3">
              <i className="bi bi-shield-lock-fill" aria-hidden="true" />
            </div>
            <h1 className="h4 fw-bold mb-1">Student Portal Sign In</h1>
            <p className="text-secondary small mb-0">
              Sign in with your college Roll Number or registered Email Address and password.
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
              <i className="bi bi-exclamation-triangle-fill mt-1" aria-hidden="true" />
              <div>{serverError}</div>
            </div>
          ) : null}

          <form onSubmit={handleSubmit} noValidate>
            <div className="mb-3">
              <label htmlFor="loginEmail" className="form-label fw-semibold">
                Roll Number or Email Address
              </label>
              <input
                id="loginEmail"
                name="email"
                type="text"
                className={`form-control ${fieldErrors.email ? 'is-invalid' : ''}`}
                placeholder="e.g., 24G01A3124 or student@college.edu"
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

            <div className="mb-3">
              <div className="d-flex justify-content-between align-items-center mb-1">
                <label htmlFor="loginPassword" className="form-label fw-semibold mb-0">
                  Password
                </label>
                <Link to="/forgot-password" className="small text-decoration-none fw-semibold">
                  Forgot password?
                </Link>
              </div>
              <div className="input-group has-validation">
                <input
                  id="loginPassword"
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  className={`form-control ${fieldErrors.password ? 'is-invalid' : ''}`}
                  placeholder="Enter your password"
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
                    Signing In...
                  </>
                ) : (
                  <>
                    <i className="bi bi-box-arrow-in-right me-2" aria-hidden="true" />
                    Sign In
                  </>
                )}
              </button>
            </div>
          </form>

          <hr className="my-4" />
          <div className="text-center text-secondary small d-flex flex-column gap-1">
            <div>
              New student?{' '}
              <Link to="/register" className="fw-semibold text-decoration-none">
                Register your college account
              </Link>
            </div>
            <div>
              Administrator or Teacher?{' '}
              <Link to="/admin/login" className="fw-semibold text-decoration-none">
                Open Admin Login
              </Link>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
