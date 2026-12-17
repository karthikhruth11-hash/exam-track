import { APP_CONFIG } from '@/config/appConfig';

/**
 * Consistent institutional footer displayed across public and portal pages.
 */
export function Footer() {
  const currentYear = new Date().getFullYear();

  return (
    <footer className="app-footer py-3 mt-auto">
      <div className="container d-flex flex-column flex-md-row align-items-center justify-content-between gap-2">
        <div className="text-center text-md-start">
          <span className="fw-semibold text-dark">{APP_CONFIG.fullName}</span>
          <span className="d-none d-sm-inline text-muted"> &middot; {APP_CONFIG.version}</span>
        </div>
        <div className="text-muted small">
          &copy; {currentYear} Academic Assessment Platform &middot; React, Bootstrap 5 &amp; PostgreSQL
        </div>
      </div>
    </footer>
  );
}
