import { Link, Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '@/hooks/useAuth';

/**
 * Guards authenticated routes and optionally restricts access to specific user roles.
 */
export function ProtectedRoute({ children, allowedRoles = null }) {
  const { loading, isAuthenticated, role } = useAuth();
  const location = useLocation();

  if (loading) {
    return (
      <div className="surface-card p-5 text-center mx-auto" style={{ maxWidth: '28rem' }}>
        <div className="spinner-border text-primary mb-3" role="status" aria-hidden="true" />
        <p className="fw-semibold text-dark mb-1">Verifying your session</p>
        <p className="text-secondary small mb-0">Loading account role and verification status...</p>
      </div>
    );
  }

  if (!isAuthenticated) {
    const loginPath = location.pathname.startsWith('/admin') ? '/admin/login' : '/login';
    return <Navigate to={loginPath} replace state={{ from: location.pathname }} />;
  }

  if (Array.isArray(allowedRoles) && allowedRoles.length > 0 && !allowedRoles.includes(role)) {
    return (
      <section className="surface-card p-5 text-center mx-auto" style={{ maxWidth: '34rem' }}>
        <div className="icon-tile icon-tile-slate mx-auto mb-3">
          <i className="bi bi-shield-exclamation" aria-hidden="true" />
        </div>
        <h1 className="h4 fw-bold mb-2">Access Restricted</h1>
        <p className="text-secondary mb-4">
          Your account role (<strong>{role || 'unassigned'}</strong>) does not have permission to
          open this route.
        </p>
        <Link to="/" className="btn btn-primary fw-semibold px-4">
          Return to Home
        </Link>
      </section>
    );
  }

  return children;
}
