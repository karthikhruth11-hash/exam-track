import { Link, useSearchParams } from 'react-router-dom';
import { useAuth } from '@/hooks/useAuth';

/**
 * Local database password recovery guidance page (no external email links or OTP required).
 */
export function ForgotPasswordPage() {
  const [searchParams] = useSearchParams();
  const { isAuthenticated } = useAuth();
  const isAdminPortal = searchParams.get('portal') === 'admin';
  const backPath = isAdminPortal ? '/admin/login' : '/login';
  const changePath = isAdminPortal ? '/reset-password?portal=admin' : '/reset-password';

  return (
    <div className="row justify-content-center">
      <div className="col-12 col-md-8 col-lg-5">
        <section className="surface-card p-4 p-md-5">
          <div className="text-center mb-4">
            <div className="icon-tile icon-tile-primary mx-auto mb-3">
              <i className="bi bi-key-fill" aria-hidden="true" />
            </div>
            <h1 className="h4 fw-bold mb-1">Manual Password Recovery</h1>
            <p className="text-secondary small mb-0">
              Email-based reset links are disabled. Passwords are managed securely in the local database.
            </p>
          </div>

          <div className="alert alert-info small mb-4" role="status">
            <strong>How to reset a forgotten password:</strong> Contact your Examination
            Administrator or Super Admin and provide your{' '}
            {isAdminPortal ? 'Faculty ID / Staff Email' : 'Roll Number and registered Email'}. An
            authorized administrator can issue a new password immediately in{' '}
            <strong>Admin &rarr; Users</strong>.
          </div>

          <div className="d-grid gap-2">
            {isAuthenticated ? (
              <Link to={changePath} className="btn btn-primary fw-semibold">
                <i className="bi bi-shield-lock me-2" aria-hidden="true" />
                Change My Current Password
              </Link>
            ) : null}
            <Link to={backPath} className="btn btn-outline-secondary fw-semibold">
              <i className="bi bi-arrow-left me-2" aria-hidden="true" />
              Back to {isAdminPortal ? 'Admin Login' : 'Student Login'}
            </Link>
          </div>
        </section>
      </div>
    </div>
  );
}
