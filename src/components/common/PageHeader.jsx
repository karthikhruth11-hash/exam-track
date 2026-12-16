/**
 * Consistent responsive header block for application pages.
 */
export function PageHeader({ eyebrow, title, description, actions = null }) {
  return (
    <div className="d-flex flex-column flex-md-row align-items-md-center justify-content-between gap-3 mb-4">
      <div>
        {eyebrow ? (
          <div className="text-uppercase fw-bold text-primary small mb-1">{eyebrow}</div>
        ) : null}
        <h1 className="h3 fw-bold mb-1 text-dark">{title}</h1>
        {description ? <p className="text-secondary mb-0">{description}</p> : null}
      </div>
      {actions ? <div className="d-flex flex-wrap gap-2">{actions}</div> : null}
    </div>
  );
}
