const VARIANT_CLASSES = {
  success: 'bg-success-subtle text-success-emphasis border border-success-subtle',
  warning: 'bg-warning-subtle text-warning-emphasis border border-warning-subtle',
  danger: 'bg-danger-subtle text-danger-emphasis border border-danger-subtle',
  info: 'bg-primary-subtle text-primary-emphasis border border-primary-subtle',
  neutral: 'bg-secondary-subtle text-secondary-emphasis border border-secondary-subtle',
};

/**
 * Reusable semantic status badge built on Bootstrap 5 subtle badges.
 */
export function StatusBadge({ label, variant = 'neutral', icon = '' }) {
  const toneClass = VARIANT_CLASSES[variant] || VARIANT_CLASSES.neutral;

  return (
    <span className={`badge rounded-pill fw-semibold px-3 py-2 ${toneClass}`}>
      {icon ? <i className={`bi ${icon} me-1`} aria-hidden="true" /> : null}
      {label}
    </span>
  );
}
