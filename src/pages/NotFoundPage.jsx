import { Link } from 'react-router-dom';

/**
 * Fallback view for unmatched routes.
 */
export function NotFoundPage() {
  return (
    <section className="surface-card p-5 text-center mx-auto" style={{ maxWidth: '34rem' }}>
      <div className="icon-tile icon-tile-primary mx-auto mb-3">
        <i className="bi bi-compass" aria-hidden="true" />
      </div>
      <h1 className="h3 fw-bold mb-2">Page Not Found (404)</h1>
      <p className="text-secondary mb-4">
        The route you requested does not exist yet or was mistyped. Portal routes for students and
        administrators will be added progressively starting in Phase 3.
      </p>
      <Link to="/" className="btn btn-primary fw-semibold px-4">
        <i className="bi bi-house-door me-2" aria-hidden="true" />
        Return to Home
      </Link>
    </section>
  );
}
