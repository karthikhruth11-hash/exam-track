import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { BotProtectionField } from '@/components/auth/BotProtectionField';
import { StatusBadge } from '@/components/common/StatusBadge';
import { useAuth } from '@/hooks/useAuth';
import { registerStudent } from '@/services/authService';
import { getAuthCooldownSeconds } from '@/utils/authRateLimiter';
import { validateRegistrationForm } from '@/utils/validators';

const INITIAL_FORM = {
  rollNumber: '',
  fullName: '',
  email: '',
  password: '',
  confirmPassword: '',
};

/**
 * Student registration interface enforcing unique roll number/email and Pending Approval workflow.
 */
export function RegisterPage() {
  const { loading: authLoading, isAuthenticated, role, refreshProfile } = useAuth();
  const submitLockRef = useRef(false);
  const [formValues, setFormValues] = useState(INITIAL_FORM);
  const [fieldErrors, setFieldErrors] = useState({});
  const [serverError, setServerError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [cooldownSeconds, setCooldownSeconds] = useState(() =>
    getAuthCooldownSeconds('student_signup'),
  );
  const [honeypot, setHoneypot] = useState('');
  const [captchaToken, setCaptchaToken] = useState('');
  const [captchaResetSignal, setCaptchaResetSignal] = useState(0);
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [registrationResult, setRegistrationResult] = useState(null);

  const handleCaptchaTokenChange = useCallback((token) => {
    setCaptchaToken(token || '');
  }, []);

  useEffect(() => {
    if (cooldownSeconds <= 0) return undefined;
    const timer = window.setTimeout(
      () => setCooldownSeconds(getAuthCooldownSeconds('student_signup')),
      1000,
    );
    return () => window.clearTimeout(timer);
  }, [cooldownSeconds]);

  if (!authLoading && isAuthenticated && !registrationResult) {
    return <Navigate to={role === 'student' ? '/student' : '/'} replace />;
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
  }

  async function handleSubmit(event) {
    event.preventDefault();
    if (submitLockRef.current || submitting) {
      return;
    }

    const activeCooldown = getAuthCooldownSeconds('student_signup');
    if (activeCooldown > 0) {
      setCooldownSeconds(activeCooldown);
      setServerError('Too many registration attempts. Please wait before trying again.');
      return;
    }

    setServerError('');

    const validation = validateRegistrationForm(formValues);
    if (!validation.isValid) {
      setFieldErrors(validation.errors);
      return;
    }

    submitLockRef.current = true;
    setSubmitting(true);
    try {
      const result = await registerStudent({
        ...formValues,
        captchaToken,
        honeypot,
      });
      setRegistrationResult(result);
      setFormValues(INITIAL_FORM);
      setFieldErrors({});
      setHoneypot('');
      if (result.session) {
        await refreshProfile();
      }
    } catch (error) {
      if (error.fieldErrors) {
        setFieldErrors((prev) => ({ ...prev, ...error.fieldErrors }));
      }
      if (error.retryAfterSeconds) {
        setCooldownSeconds(error.retryAfterSeconds);
      } else {
        setCooldownSeconds(getAuthCooldownSeconds('student_signup'));
      }
      setCaptchaResetSignal((prev) => prev + 1);
      setServerError(
        error.message || 'Unable to complete registration. Please check your connection and try again.',
      );
    } finally {
      setSubmitting(false);
      submitLockRef.current = false;
    }
  }

  if (registrationResult) {
    const { studentSummary } = registrationResult;

    return (
      <div className="row justify-content-center">
        <div className="col-12 col-lg-7">
          <section className="surface-card p-4 p-md-5">
            <div className="d-flex flex-column flex-sm-row align-items-sm-center justify-content-between gap-3 mb-4">
              <div className="d-flex align-items-center gap-3">
                <div className="icon-tile icon-tile-emerald">
                  <i className="bi bi-check2-circle" aria-hidden="true" />
                </div>
                <div>
                  <h1 className="h4 fw-bold mb-1">Registration Submitted</h1>
                  <p className="text-secondary small mb-0">
                    Your student account has been saved in PostgreSQL.
                  </p>
                </div>
              </div>
              <StatusBadge label="Approved &amp; Active" variant="success" icon="bi-check-circle-fill" />
            </div>

            <div className="bg-light-subtle border rounded-3 p-3 mb-4">
              <dl className="row mb-0 small g-2">
                <dt className="col-sm-4 text-secondary">Roll Number</dt>
                <dd className="col-sm-8 fw-semibold text-dark mb-0">{studentSummary.rollNumber}</dd>

                <dt className="col-sm-4 text-secondary">Full Name</dt>
                <dd className="col-sm-8 fw-semibold text-dark mb-0">{studentSummary.fullName}</dd>

                <dt className="col-sm-4 text-secondary">Email Address</dt>
                <dd className="col-sm-8 fw-semibold text-dark mb-0">{studentSummary.email}</dd>

                <dt className="col-sm-4 text-secondary">Account Status</dt>
                <dd className="col-sm-8 fw-semibold text-success mb-0">
                  Approved — Ready for Login
                </dd>
              </dl>
            </div>

            <div className="alert alert-success d-flex align-items-start gap-2 mb-4" role="alert">
              <i className="bi bi-check-circle-fill mt-1" aria-hidden="true" />
              <div>
                <strong>Account Active:</strong> Your student account is ready immediately—no
                email confirmation or administrator approval wait is required.
              </div>
            </div>

            <div className="d-flex flex-wrap gap-2">
              <Link to="/student" className="btn btn-primary fw-semibold px-4">
                <i className="bi bi-person-badge me-2" aria-hidden="true" />
                Open My Student Portal
              </Link>
              <Link to="/" className="btn btn-outline-secondary fw-semibold px-4">
                Back to Home
              </Link>
            </div>
          </section>
        </div>
      </div>
    );
  }

  return (
    <div className="row g-4 align-items-start justify-content-center">
      <div className="col-12 col-lg-5">
        <aside className="surface-card p-4">
          <span className="text-uppercase fw-bold text-primary small">College Registration</span>
          <h1 className="h3 fw-bold mt-1 mb-3">Student Account Registration</h1>
          <p className="text-secondary mb-4">
            Every student must register with their unique college Roll Number and Email Address
            before accessing assigned examinations.
          </p>

          <ul className="list-unstyled d-flex flex-column gap-3 mb-0 small">
            <li className="d-flex align-items-start gap-2">
              <i className="bi bi-1-circle-fill text-primary mt-1" aria-hidden="true" />
              <div>
                <strong className="d-block text-dark">Unique Identification</strong>
                <span className="text-secondary">
                  Roll numbers and email addresses are verified for uniqueness across the college.
                </span>
              </div>
            </li>
            <li className="d-flex align-items-start gap-2">
              <i className="bi bi-2-circle-fill text-primary mt-1" aria-hidden="true" />
              <div>
                <strong className="d-block text-dark">Encrypted Authentication</strong>
                <span className="text-secondary">
                  Passwords are encrypted with salted scrypt inside PostgreSQL and never stored in plain text.
                </span>
              </div>
            </li>
            <li className="d-flex align-items-start gap-2">
              <i className="bi bi-3-circle-fill text-primary mt-1" aria-hidden="true" />
              <div>
                <strong className="d-block text-dark">Instant Student Access</strong>
                <span className="text-secondary">
                  Student accounts activate immediately upon registration without email confirmation waits.
                </span>
              </div>
            </li>
          </ul>
        </aside>
      </div>

      <div className="col-12 col-lg-7">
        <section className="surface-card p-4 p-md-5">
          <h2 className="h4 fw-bold mb-1">Create Student Account</h2>
          <p className="text-secondary small mb-4">All fields marked * are required.</p>

          {serverError ? (
            <div className="alert alert-danger d-flex align-items-start gap-2" role="alert">
              <i className="bi bi-exclamation-triangle-fill mt-1" aria-hidden="true" />
              <div>{serverError}</div>
            </div>
          ) : null}

          <form onSubmit={handleSubmit} noValidate>
            <div className="row g-3">
              <div className="col-md-6">
                <label htmlFor="rollNumber" className="form-label fw-semibold">
                  Student Roll Number <span className="text-danger">*</span>
                </label>
                <input
                  id="rollNumber"
                  name="rollNumber"
                  type="text"
                  className={`form-control ${fieldErrors.rollNumber ? 'is-invalid' : ''}`}
                  placeholder="e.g., 101 or CS2026101"
                  value={formValues.rollNumber}
                  onChange={handleChange}
                  autoComplete="off"
                  disabled={submitting}
                  required
                />
                {fieldErrors.rollNumber ? (
                  <div className="invalid-feedback">{fieldErrors.rollNumber}</div>
                ) : (
                  <div className="form-text">Automatically normalized to uppercase.</div>
                )}
              </div>

              <div className="col-md-6">
                <label htmlFor="fullName" className="form-label fw-semibold">
                  Student Full Name <span className="text-danger">*</span>
                </label>
                <input
                  id="fullName"
                  name="fullName"
                  type="text"
                  className={`form-control ${fieldErrors.fullName ? 'is-invalid' : ''}`}
                  placeholder="Enter your full name"
                  value={formValues.fullName}
                  onChange={handleChange}
                  autoComplete="name"
                  disabled={submitting}
                  required
                />
                {fieldErrors.fullName ? (
                  <div className="invalid-feedback">{fieldErrors.fullName}</div>
                ) : null}
              </div>

              <div className="col-12">
                <label htmlFor="email" className="form-label fw-semibold">
                  Email Address <span className="text-danger">*</span>
                </label>
                <input
                  id="email"
                  name="email"
                  type="email"
                  className={`form-control ${fieldErrors.email ? 'is-invalid' : ''}`}
                  placeholder="student@college.edu"
                  value={formValues.email}
                  onChange={handleChange}
                  autoComplete="email"
                  disabled={submitting}
                  required
                />
                {fieldErrors.email ? (
                  <div className="invalid-feedback">{fieldErrors.email}</div>
                ) : null}
              </div>

              <div className="col-md-6">
                <label htmlFor="password" className="form-label fw-semibold">
                  Password <span className="text-danger">*</span>
                </label>
                <div className="input-group has-validation">
                  <input
                    id="password"
                    name="password"
                    type={showPassword ? 'text' : 'password'}
                    className={`form-control ${fieldErrors.password ? 'is-invalid' : ''}`}
                    placeholder="Minimum 8 characters"
                    value={formValues.password}
                    onChange={handleChange}
                    autoComplete="new-password"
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
                <div className="form-text">
                  Use 8+ characters with uppercase, lowercase, and a number.
                </div>
              </div>

              <div className="col-md-6">
                <label htmlFor="confirmPassword" className="form-label fw-semibold">
                  Confirm Password <span className="text-danger">*</span>
                </label>
                <div className="input-group has-validation">
                  <input
                    id="confirmPassword"
                    name="confirmPassword"
                    type={showConfirmPassword ? 'text' : 'password'}
                    className={`form-control ${fieldErrors.confirmPassword ? 'is-invalid' : ''}`}
                    placeholder="Re-enter password"
                    value={formValues.confirmPassword}
                    onChange={handleChange}
                    autoComplete="new-password"
                    disabled={submitting}
                    required
                  />
                  <button
                    type="button"
                    className="btn btn-outline-secondary"
                    onClick={() => setShowConfirmPassword((prev) => !prev)}
                    aria-label={showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'}
                  >
                    <i className={`bi ${showConfirmPassword ? 'bi-eye-slash' : 'bi-eye'}`} />
                  </button>
                  {fieldErrors.confirmPassword ? (
                    <div className="invalid-feedback">{fieldErrors.confirmPassword}</div>
                  ) : null}
                </div>
              </div>
            </div>

            <BotProtectionField
              honeypotValue={honeypot}
              onHoneypotChange={setHoneypot}
              onCaptchaTokenChange={handleCaptchaTokenChange}
              resetSignal={captchaResetSignal}
            />

            <div className="d-grid mt-4">
              <button
                type="submit"
                className="btn btn-primary btn-lg fw-semibold"
                disabled={submitting || cooldownSeconds > 0}
              >
                {submitting ? (
                  <>
                    <span
                      className="spinner-border spinner-border-sm me-2"
                      role="status"
                      aria-hidden="true"
                    />
                    Registering Student Account...
                  </>
                ) : cooldownSeconds > 0 ? (
                  `Please wait ${cooldownSeconds}s before retrying...`
                ) : (
                  <>
                    <i className="bi bi-person-plus me-2" aria-hidden="true" />
                    Register Account
                  </>
                )}
              </button>
            </div>
          </form>

          <hr className="my-4" />
          <p className="text-center text-secondary small mb-0">
            Already registered?{' '}
            <Link to="/login" className="fw-semibold text-decoration-none">
              Sign in to Student Portal
            </Link>
          </p>
        </section>
      </div>
    </div>
  );
}
