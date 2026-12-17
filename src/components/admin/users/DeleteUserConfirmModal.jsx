import { useState } from 'react';

/**
 * Confirmation dialog preventing accidental permanent deletion of user records and auth credentials.
 */
export function DeleteUserConfirmModal({ userRow, onClose, onConfirmDelete }) {
  const [confirmText, setConfirmText] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(event) {
    event.preventDefault();
    setError('');

    if (confirmText.trim().toUpperCase() !== 'DELETE') {
      setError('Type DELETE in capital letters to authorize permanent deletion.');
      return;
    }

    if (!reason.trim()) {
      setError('Enter an administrative reason for audit logging.');
      return;
    }

    setSubmitting(true);
    try {
      await onConfirmDelete({
        targetUserId: userRow.user_id,
        confirmText: confirmText.trim().toUpperCase(),
        reason: reason.trim(),
      });
    } catch (err) {
      setError(err.message || 'Unable to permanently delete account.');
      setSubmitting(false);
    }
  }

  return (
    <div
      className="modal d-block bg-dark bg-opacity-50"
      tabIndex="-1"
      role="dialog"
      aria-modal="true"
      aria-labelledby="deleteUserModalTitle"
    >
      <div className="modal-dialog modal-dialog-centered">
        <div className="modal-content">
          <form onSubmit={handleSubmit}>
            <div className="modal-header bg-danger-subtle">
              <h2 className="modal-title h5 fw-bold text-danger-emphasis" id="deleteUserModalTitle">
                Confirm Permanent Account Deletion
              </h2>
              <button
                type="button"
                className="btn-close"
                aria-label="Close"
                onClick={onClose}
                disabled={submitting}
              />
            </div>

            <div className="modal-body d-flex flex-column gap-3">
              <div className="alert alert-danger py-2 small mb-0">
                <strong>Irreversible Action:</strong> This permanently removes the user&apos;s
                authentication account, active sessions, profile, storage objects, and associated
                examination attempts/results ({userRow.exam_attempts_count ?? 0} attempt(s),{' '}
                {userRow.published_results_count ?? 0} published result(s)). If you only want to
                revoke access and keep records, use <strong>Deactivate</strong> instead.
              </div>

              <div className="p-3 rounded-3 bg-light-subtle border small">
                <div>
                  <strong>Name:</strong> {userRow.full_name}
                </div>
                <div>
                  <strong>Email:</strong> {userRow.email}
                </div>
                <div>
                  <strong>Role / ID:</strong> {userRow.role} ({userRow.identifier || '—'})
                </div>
              </div>

              {error ? (
                <div className="alert alert-danger py-2 small mb-0" role="alert">
                  {error}
                </div>
              ) : null}

              <div>
                <label htmlFor="deleteReasonInput" className="form-label small fw-semibold">
                  Deletion Reason (Audit Log) <span className="text-danger">*</span>
                </label>
                <textarea
                  id="deleteReasonInput"
                  rows={2}
                  className="form-control"
                  placeholder="e.g., Duplicate test registration removed per retention policy"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  disabled={submitting}
                  required
                />
              </div>

              <div>
                <label htmlFor="deleteConfirmKeyword" className="form-label small fw-semibold">
                  Type <code>DELETE</code> to confirm <span className="text-danger">*</span>
                </label>
                <input
                  id="deleteConfirmKeyword"
                  type="text"
                  className="form-control"
                  placeholder="DELETE"
                  value={confirmText}
                  onChange={(e) => setConfirmText(e.target.value)}
                  disabled={submitting}
                  required
                />
              </div>
            </div>

            <div className="modal-footer">
              <button
                type="button"
                className="btn btn-outline-secondary"
                onClick={onClose}
                disabled={submitting}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="btn btn-danger fw-semibold"
                disabled={submitting || confirmText.trim().toUpperCase() !== 'DELETE'}
              >
                {submitting ? 'Deleting Account...' : 'Delete Permanently'}
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
