import { useState } from 'react';

/**
 * Audited mark-correction dialog requiring an explicit administrative justification.
 */
export function ResultCorrectionModal({ resultRow, onClose, onSave }) {
  const [newMarks, setNewMarks] = useState(String(resultRow.marks_obtained ?? 0));
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  async function handleSubmit(event) {
    event.preventDefault();
    setError('');

    const parsedMarks = Number(newMarks);
    const maxMarks = Number(resultRow.total_marks);

    if (Number.isNaN(parsedMarks) || parsedMarks < 0 || parsedMarks > maxMarks) {
      setError(`Marks must be between 0 and ${maxMarks}.`);
      return;
    }

    if (!reason.trim()) {
      setError('An audit reason is required to modify evaluated marks.');
      return;
    }

    setSaving(true);
    try {
      await onSave({
        examResultId: resultRow.exam_result_id,
        newMarks: parsedMarks,
        reason: reason.trim(),
      });
    } catch (err) {
      setError(err.message || 'Failed to save mark correction.');
      setSaving(false);
    }
  }

  return (
    <div
      className="modal d-block bg-dark bg-opacity-50"
      tabIndex="-1"
      role="dialog"
      aria-modal="true"
      aria-labelledby="resultCorrectionTitle"
    >
      <div className="modal-dialog modal-dialog-centered">
        <div className="modal-content">
          <form onSubmit={handleSubmit}>
            <div className="modal-header">
              <h2 className="modal-title h5 fw-bold" id="resultCorrectionTitle">
                Audited Mark Correction
              </h2>
              <button
                type="button"
                className="btn-close"
                aria-label="Close"
                onClick={onClose}
                disabled={saving}
              />
            </div>

            <div className="modal-body d-flex flex-column gap-3">
              <div className="small text-secondary">
                Student: <strong className="text-dark">{resultRow.full_name}</strong> (
                <strong className="text-dark">{resultRow.roll_number}</strong>) &middot; Current
                Marks: <strong>{resultRow.marks_obtained}</strong> / {resultRow.total_marks}
              </div>

              {error ? (
                <div className="alert alert-danger py-2 small mb-0" role="alert">
                  {error}
                </div>
              ) : null}

              <div>
                <label htmlFor="correctedMarksInput" className="form-label small fw-semibold">
                  Corrected Marks (Max {resultRow.total_marks}) <span className="text-danger">*</span>
                </label>
                <input
                  id="correctedMarksInput"
                  type="number"
                  step="0.25"
                  min={0}
                  max={resultRow.total_marks}
                  className="form-control"
                  value={newMarks}
                  onChange={(e) => {
                    setNewMarks(e.target.value);
                    setError('');
                  }}
                  disabled={saving}
                  required
                />
              </div>

              <div>
                <label htmlFor="correctionReasonInput" className="form-label small fw-semibold">
                  Audit Reason <span className="text-danger">*</span>
                </label>
                <textarea
                  id="correctionReasonInput"
                  rows={3}
                  className="form-control"
                  placeholder="Document why these marks are being adjusted..."
                  value={reason}
                  onChange={(e) => {
                    setReason(e.target.value);
                    setError('');
                  }}
                  disabled={saving}
                  required
                />
              </div>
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
                {saving ? 'Saving Correction...' : 'Save Audited Correction'}
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
