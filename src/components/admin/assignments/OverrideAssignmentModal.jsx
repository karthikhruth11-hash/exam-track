import { useState } from 'react';

/**
 * Audited confirmation modal required when an administrator reassigns a locked assignment.
 */
export function OverrideAssignmentModal({ title, description, onClose, onConfirm }) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  async function handleSubmit(event) {
    event.preventDefault();
    if (!reason.trim()) {
      setError('An audit reason is required to modify a locked assignment.');
      return;
    }

    setSaving(true);
    try {
      await onConfirm(reason.trim());
    } catch (err) {
      setError(err.message || 'Audited reassignment failed.');
      setSaving(false);
    }
  }

  return (
    <div
      className="modal d-block bg-dark bg-opacity-50"
      tabIndex="-1"
      role="dialog"
      aria-modal="true"
      aria-labelledby="overrideAssignModalTitle"
    >
      <div className="modal-dialog modal-dialog-centered">
        <div className="modal-content">
          <form onSubmit={handleSubmit}>
            <div className="modal-header">
              <h2 className="modal-title h5 fw-bold" id="overrideAssignModalTitle">
                {title || 'Audited Assignment Override'}
              </h2>
              <button
                type="button"
                className="btn-close"
                aria-label="Close"
                onClick={onClose}
                disabled={saving}
              />
            </div>

            <div className="modal-body">
              <div className="alert alert-warning small" role="alert">
                <i className="bi bi-shield-lock-fill me-2" aria-hidden="true" />
                {description}
              </div>

              {error ? (
                <div className="alert alert-danger py-2 small" role="alert">
                  {error}
                </div>
              ) : null}

              <label htmlFor="overrideReasonInput" className="form-label small fw-semibold">
                Audit Reason <span className="text-danger">*</span>
              </label>
              <textarea
                id="overrideReasonInput"
                rows={3}
                className="form-control"
                placeholder="Explain why this locked assignment is being updated..."
                value={reason}
                onChange={(e) => {
                  setReason(e.target.value);
                  setError('');
                }}
                disabled={saving}
                required
              />
            </div>

            <div className="modal-footer">
              <button
                type="button"
                className="btn btn-outline-secondary"
                onClick={onClose}
                disabled={saving}
              >
                Cancel
              </button>
              <button type="submit" className="btn btn-warning fw-semibold" disabled={saving}>
                {saving ? 'Applying Override...' : 'Confirm Audited Change'}
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
