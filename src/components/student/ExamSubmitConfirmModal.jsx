/**
 * Confirmation dialog displayed before final submission showing answered and unanswered counts.
 */
export function ExamSubmitConfirmModal({
  totalQuestions,
  answeredCount,
  unansweredCount,
  markedCount,
  submitting,
  error,
  onCancel,
  onConfirm,
}) {
  return (
    <div
      className="modal d-block bg-dark bg-opacity-50"
      tabIndex="-1"
      role="dialog"
      aria-modal="true"
      aria-labelledby="submitExamConfirmTitle"
    >
      <div className="modal-dialog modal-dialog-centered">
        <div className="modal-content">
          <div className="modal-header">
            <h2 className="modal-title h5 fw-bold" id="submitExamConfirmTitle">
              Confirm Final Examination Submission
            </h2>
            <button
              type="button"
              className="btn-close"
              aria-label="Close"
              onClick={onCancel}
              disabled={submitting}
            />
          </div>

          <div className="modal-body d-flex flex-column gap-3">
            {error ? (
              <div className="alert alert-danger py-2 small mb-0" role="alert">
                {error}
              </div>
            ) : null}

            <div className="row g-2 text-center">
              <div className="col-4">
                <div className="p-2 rounded border bg-light-subtle">
                  <div className="small text-secondary">Total</div>
                  <div className="h5 fw-bold mb-0">{totalQuestions}</div>
                </div>
              </div>
              <div className="col-4">
                <div className="p-2 rounded border bg-success-subtle text-success-emphasis">
                  <div className="small">Answered</div>
                  <div className="h5 fw-bold mb-0">{answeredCount}</div>
                </div>
              </div>
              <div className="col-4">
                <div className="p-2 rounded border bg-warning-subtle text-warning-emphasis">
                  <div className="small">Unanswered</div>
                  <div className="h5 fw-bold mb-0">{unansweredCount}</div>
                </div>
              </div>
            </div>

            {markedCount > 0 ? (
              <div className="small text-warning-emphasis">
                <i className="bi bi-flag-fill me-1" aria-hidden="true" />
                You still have <strong>{markedCount}</strong> question(s) marked for review.
              </div>
            ) : null}

            <div className="alert alert-info py-2 small mb-0">
              Once submitted, you cannot change your answers or restart this examination attempt.
            </div>
          </div>

          <div className="modal-footer">
            <button
              type="button"
              className="btn btn-outline-secondary"
              onClick={onCancel}
              disabled={submitting}
            >
              Review Questions
            </button>
            <button
              type="button"
              className="btn btn-success fw-semibold"
              onClick={onConfirm}
              disabled={submitting}
            >
              {submitting ? 'Submitting Exam...' : 'Submit Examination Now'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
