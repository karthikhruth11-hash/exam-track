import { useState } from 'react';

/**
 * Modal dialog for creating a new question paper set.
 */
export function CreateSetModal({ onClose, onCreate }) {
  const [code, setCode] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [totalQuestions, setTotalQuestions] = useState(20);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  async function handleSubmit(event) {
    event.preventDefault();
    setError('');

    if (!code.trim() || !title.trim()) {
      setError('Both Set Code (e.g. SET_D) and Set Title (e.g. Set D) are required.');
      return;
    }

    const parsedTotal = Number.parseInt(totalQuestions, 10);
    if (!Number.isInteger(parsedTotal) || parsedTotal < 1 || parsedTotal > 200) {
      setError('Target question count must be between 1 and 200.');
      return;
    }

    setSaving(true);
    try {
      await onCreate({
        code: code.trim(),
        title: title.trim(),
        description: description.trim(),
        totalQuestions: parsedTotal,
      });
    } catch (err) {
      setError(err.message || 'Unable to create question set.');
      setSaving(false);
    }
  }

  return (
    <div
      className="modal d-block bg-dark bg-opacity-50"
      tabIndex="-1"
      role="dialog"
      aria-modal="true"
      aria-labelledby="createSetModalTitle"
    >
      <div className="modal-dialog modal-dialog-centered">
        <div className="modal-content">
          <form onSubmit={handleSubmit}>
            <div className="modal-header">
              <h2 className="modal-title h5 fw-bold" id="createSetModalTitle">
                Create Question Paper Set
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
              {error ? (
                <div className="alert alert-danger py-2 small mb-0" role="alert">
                  {error}
                </div>
              ) : null}

              <div>
                <label htmlFor="setCodeInput" className="form-label small fw-semibold">
                  Set Code <span className="text-danger">*</span>
                </label>
                <input
                  id="setCodeInput"
                  type="text"
                  className="form-control"
                  placeholder="e.g., SET_D"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  disabled={saving}
                  required
                />
              </div>

              <div>
                <label htmlFor="setTitleInput" className="form-label small fw-semibold">
                  Set Title <span className="text-danger">*</span>
                </label>
                <input
                  id="setTitleInput"
                  type="text"
                  className="form-control"
                  placeholder="e.g., Set D"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  disabled={saving}
                  required
                />
              </div>

              <div>
                <label htmlFor="setCountInput" className="form-label small fw-semibold">
                  Required Question Count
                </label>
                <input
                  id="setCountInput"
                  type="number"
                  min={1}
                  max={200}
                  className="form-control"
                  value={totalQuestions}
                  onChange={(e) => setTotalQuestions(e.target.value)}
                  disabled={saving}
                />
              </div>

              <div>
                <label htmlFor="setDescInput" className="form-label small fw-semibold">
                  Description (Optional)
                </label>
                <textarea
                  id="setDescInput"
                  rows={2}
                  className="form-control"
                  placeholder="Optional paper notes or syllabus scope"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  disabled={saving}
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
              <button type="submit" className="btn btn-primary fw-semibold" disabled={saving}>
                {saving ? 'Creating...' : 'Create Set'}
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
