import { useCallback, useRef, useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { BotProtectionField } from '@/components/auth/BotProtectionField';
import { StatusBadge } from '@/components/common/StatusBadge';
import { useAuth } from '@/hooks/useAuth';
import { registerStaffRequest } from '@/services/authService';
import { validateStaffRegistrationForm } from '@/utils/validators';

const INITIAL_FORM = {
  staffCode: '',
  fullName: '',
  email: '',
  department: '',
  requestedRole: 'teacher',
  password: '',
  confirmPassword: '',
};

/**
 * Faculty and Administrator registration page.
 * All staff accounts require Super Admin approval before they can sign in to /admin.
 */
export function AdminRegisterPage() {
  const { loading: authLoading, isAuthenticated, role } = useAuth();
  const submitLockRef = useRef(false);
  const [formValues, setFormValues] = useState(INITIAL_FORM);
  const [fieldErrors, setFieldErrors] = useState({});
  const [serverError, setServerError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [honeypot, setHoneypot] = useState('');
  const [captchaToken, setCaptchaToken] = useState('');
  const [captchaResetSignal, setCaptchaResetSignal] = useState(0);
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [submittedResult, setSubmittedResult] = useState(null);

  const handleCaptchaTokenChange = useCallback((token) => {
    setCaptchaToken(token || '');
  }, []);

  if (!authLoading && isAuthenticated && !submittedResult) {
    if (role === 'super_admin' || role === 'admin' || role === 'teacher') {
      return <Navigate to="/admin" replace />;
    }
    if (role === 'student') {
      return <Navigate to="/student" replace />;
    }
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

    setServerError('');

    const validation = validateStaffRegistrationForm(formValues);
    if (!validation.isValid) {
      setFieldErrors(validation.errors);
      return;
    }

    submitLockRef.current = true;
    setSubmitting(true);
    try {
      const res = await registerStaffRequest({
        ...formValues,
        captchaToken,
        honeypot,
      });
      setSubmittedResult(res.staffSummary);
      setFormValues(INITIAL_FORM);
      setFieldErrors({});
      setHoneypot('');
    } catch (error) {
      if (error.fieldErrors) {
        setFieldErrors((prev) => ({ ...prev, ...error.fieldErrors }));
      }
      setCaptchaResetSignal((prev) => prev + 1);
      setServerError(error.message || 'Unable to submit faculty/admin registration.');
    } finally {
      setSubmitting(false);
      submitLockRef.current = false;
    }
  }

  if (submittedResult) {
    return (
      <div className="row justify-content-center">
        <div className="col-12 col-lg-7">
          <section className="surface-card p-4 p-md-5">
            <div className="d-flex flex-column flex-sm-row align-items-sm-center justify-content-between gap-3 mb-4">
              <div className="d-flex align-items-center gap-3">
                <div className="icon-tile icon-tile-slate">
                  <i className="bi bi-hourglass-split" aria-hidden="true" />
                </div>
                <div>
                  <h1 className="h4 fw-bold mb-1">Faculty / Admin Request Submitted</h1>
                  <p className="text-secondary small mb-0">
                    Waiting for primary administrator approval before login is enabled.
                  </p>
                </div>
              </div>
              <StatusBadge label="Pending Approval" variant="warning" icon="bi-shield-lock" />
            </div>

            <div className="bg-light-subtle border rounded-3 p-3 mb-4">
              <dl className="row mb-0 small g-2">
                <dt className="col-sm-4 text-secondary">Faculty / Staff ID</dt>
                <dd className="col-sm-8 fw-semibold text-dark mb-0">{submittedResult.staffCode}</dd>

                <dt className="col-sm-4 text-secondary">Full Name</dt>
                <dd className="col-sm-8 fw-semibold text-dark mb-0">{submittedResult.fullName}</dd>

                <dt className="col-sm-4 text-secondary">Email Address</dt>
                <dd className="col-sm-8 fw-semibold text-dark mb-0">{submittedResult.email}</dd>

                <dt className="col-sm-4 text-secondary">Department</dt>
                <dd className="col-sm-8 fw-semibold text-dark mb-0">
                  {submittedResult.department || '—'}
                </dd>

                <dt className="col-sm-4 text-secondary">Requested Role</dt>
                <dd className="col-sm-8 fw-semibold text-dark text-capitalize mb-0">
                  {submittedResult.requestedRole}
                </dd>

                <dt className="col-sm-4 text-secondary">Approval Status</dt>
                <dd className="col-sm-8 fw-semibold text-warning-emphasis mb-0">
                  Pending Primary Administrator Approval
                </dd>
              </dl>
            </div>

            <div className="alert alert-warning d-flex align-items-start gap-2 mb-4" role="alert">
              <i className="bi bi-lock-fill mt-1" aria-hidden="true" />
              <div>
                <strong>Access Locked Until Approved:</strong> For examination security, new faculty
                and administrator accounts cannot sign in until verified and approved by the primary
                administrator.
              </div>
            </div>

            <div className="d-flex flex-wrap gap-2">
              <Link to="/admin/login" className="btn btn-primary fw-semibold px-4">
                <i className="bi bi-box-arrow-in-right me-2" aria-hidden="true" />
                Go to Admin Login
              </Link>
              <Link to="/" className="btn btn-outline-secondary fw-semibold px-4">
                Return to Home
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
          <span className="text-uppercase fw-bold text-primary small">Faculty &amp; Staff Access</span>
          <h1 className="h3 fw-bold mt-1 mb-3">Faculty / Admin Registration</h1>
          <p className="text-secondary mb-4">
            Instructors and examination administrators must register here and wait for verification
            by the primary administrator before accessing the Admin Dashboard.
          </p>

          <ul className="list-unstyled d-flex flex-column gap-3 mb-0 small">
            <li className="d-flex align-items-start gap-2">
              <i className="bi bi-shield-lock-fill text-primary mt-1" aria-hidden="true" />
              <div>
                <strong className="d-block text-dark">Strict Verification Gate</strong>
                <span className="text-secondary">
                  Submitting this form does not grant admin permissions automatically.
                </span>
              </div>
            </li>
            <li className="d-flex align-items-start gap-2">
              <i className="bi bi-person-check-fill text-primary mt-1" aria-hidden="true" />
              <div>
                <strong className="d-block text-dark">Primary Administrator Approval</strong>
                <span className="text-secondary">
                  Only approved staff accounts can sign in at the Admin Login page.
                </span>
              </div>
            </li>
          </ul>
        </aside>
      </div>

      <div className="col-12 col-lg-7">
        <section className="surface-card p-4 p-md-5">
          <h2 className="h4 fw-bold mb-1">Request Faculty / Admin Account</h2>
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
                <label htmlFor="staffCode" className="form-label fw-semibold">
                  Faculty / Staff ID <span className="text-danger">*</span>
                </label>
                <input
                  id="staffCode"
                  name="staffCode"
                  type="text"
                  className={`form-control ${fieldErrors.staffCode ? 'is-invalid' : ''}`}
                  placeholder="e.g., FAC101"
                  value={formValues.staffCode}
                  onChange={handleChange}
                  disabled={submitting}
                  required
                />
                {fieldErrors.staffCode ? (
                  <div className="invalid-feedback">{fieldErrors.staffCode}</div>
                ) : null}
              </div>

              <div className="col-md-6">
                <label htmlFor="staffFullName" className="form-label fw-semibold">
                  Full Name <span className="text-danger">*</span>
                </label>
                <input
                  id="staffFullName"
                  name="fullName"
                  type="text"
                  className={`form-control ${fieldErrors.fullName ? 'is-invalid' : ''}`}
                  placeholder="Enter your full name"
                  value={formValues.fullName}
                  onChange={handleChange}
                  disabled={submitting}
                  required
                />
                {fieldErrors.fullName ? (
                  <div className="invalid-feedback">{fieldErrors.fullName}</div>
                ) : null}
              </div>

              <div className="col-md-6">
                <label htmlFor="staffEmail" className="form-label fw-semibold">
                  Official Email Address <span className="text-danger">*</span>
                </label>
                <input
                  id="staffEmail"
                  name="email"
                  type="email"
                  className={`form-control ${fieldErrors.email ? 'is-invalid' : ''}`}
                  placeholder="faculty@college.edu"
                  value={formValues.email}
                  onChange={handleChange}
                  disabled={submitting}
                  required
                />
                {fieldErrors.email ? (
                  <div className="invalid-feedback">{fieldErrors.email}</div>
                ) : null}
              </div>

              <div className="col-md-6">
                <label htmlFor="staffDepartment" className="form-label fw-semibold">
                  Department
                </label>
                <input
                  id="staffDepartment"
                  name="department"
                  type="text"
                  className={`form-control ${fieldErrors.department ? 'is-invalid' : ''}`}
                  placeholder="e.g., Computer Science"
                  value={formValues.department}
                  onChange={handleChange}
                  disabled={submitting}
                />
                {fieldErrors.department ? (
                  <div className="invalid-feedback">{fieldErrors.department}</div>
                ) : null}
              </div>

              <div className="col-12">
                <label htmlFor="requestedRole" className="form-label fw-semibold">
                  Requested Role <span className="text-danger">*</span>
                </label>
                <select
                  id="requestedRole"
                  name="requestedRole"
                  className={`form-select ${fieldErrors.requestedRole ? 'is-invalid' : ''}`}
                  value={formValues.requestedRole}
                  onChange={handleChange}
                  disabled={submitting}
                >
                  <option value="teacher">Teacher / Faculty</option>
                  <option value="admin">Administrator</option>
                </select>
                {fieldErrors.requestedRole ? (
                  <div className="invalid-feedback">{fieldErrors.requestedRole}</div>
                ) : null}
              </div>

              <div className="col-md-6">
                <label htmlFor="staffPassword" className="form-label fw-semibold">
                  Password <span className="text-danger">*</span>
                </label>
                <div className="input-group has-validation">
                  <input
                    id="staffPassword"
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
              </div>

              <div className="col-md-6">
                <label htmlFor="staffConfirmPassword" className="form-label fw-semibold">
                  Confirm Password <span className="text-danger">*</span>
                </label>
                <div className="input-group has-validation">
                  <input
                    id="staffConfirmPassword"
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
                disabled={submitting}
              >
                {submitting ? 'Submitting Request...' : 'Submit Faculty / Admin Request'}
              </button>
            </div>
          </form>

          <hr className="my-4" />
          <p className="text-center text-secondary small mb-0">
            Already approved?{' '}
            <Link to="/admin/login" className="fw-semibold text-decoration-none">
              Sign in at Admin Login
            </Link>
          </p>
        </section>
      </div>
    </div>
  );
}
