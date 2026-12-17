import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useAuth } from '@/hooks/useAuth';
import { changeAuthenticatedPassword } from '@/services/authService';
import { validateConfirmPassword, validatePassword } from '@/utils/validators';

/**
 * Allows signed-in users to change their password directly in PostgreSQL without email links.
 */
export function ResetPasswordPage() {
  const [searchParams] = useSearchParams();
  const { isAuthenticated } = useAuth();
  const isAdminPortal = searchParams.get('portal') === 'admin';
  const signInPath = isAdminPortal ? '/admin/login' : '/login';

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [completed, setCompleted] = useState(false);

  async function handleUpdatePassword(event) {
    event.preventDefault();
    setError('');

    if (!currentPassword) {
      setError('Current password is required.');
      return;
    }
    const pwErr = validatePassword(newPassword);
    if (pwErr) {
      setError(pwErr);
      return;
    }
    const confirmErr = validateConfirmPassword(newPassword, confirmPassword);
    if (confirmErr) {
      setError(confirmErr);
      return;
    }

    setSaving(true);
    try {
      await changeAuthenticatedPassword({ currentPassword, newPassword });
      setCompleted(true);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
    } catch (err) {
      setError(err.message || 'Unable to update password.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="row justify-content-center">
      <div className="col-12 col-md-8 col-lg-5">
        <section className="surface-card p-4 p-md-5">
          <div className="text-center mb-4">
            <div className="icon-tile icon-tile-emerald mx-auto mb-3">
              <i className="bi bi-shield-lock-fill" aria-hidden="true" />
            </div>
            <h1 className="h4 fw-bold mb-1">Change Account Password</h1>
            <p className="text-secondary small mb-0">
              Update your password directly in the local database with scrypt encryption.
            </p>
          </div>

          {error ? (
            <div className="alert alert-danger py-2 small" role="alert">
              {error}
            </div>
          ) : null}

          {completed ? (
            <div className="d-flex flex-column gap-3">
              <div className="alert alert-success small mb-0" role="status">
                <strong>Password Updated:</strong> Your new password is active immediately across
                the local database.
              </div>
              <Link to={signInPath} className="btn btn-primary fw-semibold">
                Continue to Portal
              </Link>
            </div>
          ) : !isAuthenticated ? (
            <div className="d-flex flex-column gap-3">
              <div className="alert alert-warning small mb-0" role="status">
                Sign in first to change your own password, or ask an authorized Exam Administrator
                to reset your password manually in <strong>Admin &rarr; Users</strong>.
              </div>
              <Link to={signInPath} className="btn btn-primary fw-semibold">
                Go to {isAdminPortal ? 'Admin Login' : 'Student Login'}
              </Link>
            </div>
          ) : (
            <form onSubmit={handleUpdatePassword} noValidate>
              <div className="mb-3">
                <label htmlFor="currentPasswordInput" className="form-label fw-semibold">
                  Current Password
                </label>
                <input
                  id="currentPasswordInput"
                  type={showPassword ? 'text' : 'password'}
                  className="form-control"
                  placeholder="Enter your current password"
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  disabled={saving}
                  required
                />
              </div>

              <div className="mb-3">
                <label htmlFor="newPasswordInput" className="form-label fw-semibold">
                  New Password
                </label>
                <div className="input-group">
                  <input
                    id="newPasswordInput"
                    type={showPassword ? 'text' : 'password'}
                    className="form-control"
                    placeholder="Minimum 8 chars (A-Z, a-z, 0-9)"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    disabled={saving}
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
                </div>
              </div>

              <div className="mb-4">
                <label htmlFor="confirmNewPasswordInput" className="form-label fw-semibold">
                  Confirm New Password
                </label>
                <input
                  id="confirmNewPasswordInput"
                  type={showPassword ? 'text' : 'password'}
                  className="form-control"
                  placeholder="Re-enter new password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  disabled={saving}
                  required
                />
              </div>

              <div className="d-grid gap-2">
                <button
                  type="submit"
                  className="btn btn-primary btn-lg fw-semibold"
                  disabled={saving}
                >
                  {saving ? 'Updating Password...' : 'Save New Password'}
                </button>
              </div>
            </form>
          )}
        </section>
      </div>
    </div>
  );
}
