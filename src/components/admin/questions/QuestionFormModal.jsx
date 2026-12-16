import { useState } from 'react';

/**
 * Modal dialog for adding or editing an individual MCQ question.
 */
export function QuestionFormModal({ quizSet, initialQuestion = null, onClose, onSave }) {
  const isEditing = Boolean(initialQuestion);
  const [formValues, setFormValues] = useState({
    questionNumber: initialQuestion?.question_number ?? '',
    questionText: initialQuestion?.question_text ?? '',
    optionA: initialQuestion?.option_a ?? '',
    optionB: initialQuestion?.option_b ?? '',
    optionC: initialQuestion?.option_c ?? '',
    optionD: initialQuestion?.option_d ?? '',
    correctOption: initialQuestion?.correct_option ?? 'A',
    explanation: initialQuestion?.explanation ?? '',
    isActive: initialQuestion?.is_active ?? true,
  });
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  function handleChange(event) {
    const { name, value, type, checked } = event.target;
    setFormValues((prev) => ({
      ...prev,
      [name]: type === 'checkbox' ? checked : value,
    }));
    if (error) {
      setError('');
    }
  }

  async function handleSubmit(event) {
    event.preventDefault();
    setError('');

    if (
      !formValues.questionText.trim() ||
      !formValues.optionA.trim() ||
      !formValues.optionB.trim() ||
      !formValues.optionC.trim() ||
      !formValues.optionD.trim()
    ) {
      setError('Question text and all four options (A, B, C, D) are required.');
      return;
    }

    setSaving(true);
    try {
      await onSave({
        quizSetId: quizSet.id,
        questionId: initialQuestion?.id ?? null,
        questionNumber: formValues.questionNumber ? Number(formValues.questionNumber) : null,
        questionText: formValues.questionText,
        optionA: formValues.optionA,
        optionB: formValues.optionB,
        optionC: formValues.optionC,
        optionD: formValues.optionD,
        correctOption: formValues.correctOption,
        explanation: formValues.explanation,
        isActive: formValues.isActive,
      });
    } catch (err) {
      setError(err.message || 'Unable to save question.');
      setSaving(false);
    }
  }

  return (
    <div
      className="modal d-block bg-dark bg-opacity-50"
      tabIndex="-1"
      role="dialog"
      aria-modal="true"
      aria-labelledby="questionFormModalTitle"
    >
      <div className="modal-dialog modal-lg modal-dialog-centered modal-dialog-scrollable">
        <div className="modal-content">
          <form onSubmit={handleSubmit}>
            <div className="modal-header">
              <h2 className="modal-title h5 fw-bold" id="questionFormModalTitle">
                {isEditing ? `Edit Question — ${quizSet.title}` : `Add Question — ${quizSet.title}`}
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

              <div className="row g-3">
                <div className="col-sm-4">
                  <label htmlFor="questionNumberInput" className="form-label small fw-semibold">
                    Question # (Optional)
                  </label>
                  <input
                    id="questionNumberInput"
                    name="questionNumber"
                    type="number"
                    min={1}
                    max={quizSet.total_questions}
                    className="form-control"
                    placeholder="Auto"
                    value={formValues.questionNumber}
                    onChange={handleChange}
                    disabled={saving}
                  />
                </div>
                <div className="col-sm-4">
                  <label htmlFor="correctOptionSelect" className="form-label small fw-semibold">
                    Correct Answer <span className="text-danger">*</span>
                  </label>
                  <select
                    id="correctOptionSelect"
                    name="correctOption"
                    className="form-select"
                    value={formValues.correctOption}
                    onChange={handleChange}
                    disabled={saving}
                  >
                    <option value="A">Option A</option>
                    <option value="B">Option B</option>
                    <option value="C">Option C</option>
                    <option value="D">Option D</option>
                  </select>
                </div>
                <div className="col-sm-4 d-flex align-items-end">
                  <div className="form-check form-switch mb-2">
                    <input
                      id="questionActiveSwitch"
                      name="isActive"
                      type="checkbox"
                      className="form-check-input"
                      checked={formValues.isActive}
                      onChange={handleChange}
                      disabled={saving}
                    />
                    <label htmlFor="questionActiveSwitch" className="form-check-label small fw-semibold">
                      Question Active
                    </label>
                  </div>
                </div>
              </div>

              <div>
                <label htmlFor="questionTextInput" className="form-label small fw-semibold">
                  Question Text <span className="text-danger">*</span>
                </label>
                <textarea
                  id="questionTextInput"
                  name="questionText"
                  rows={3}
                  className="form-control"
                  placeholder="Enter the full multiple-choice question..."
                  value={formValues.questionText}
                  onChange={handleChange}
                  disabled={saving}
                  required
                />
              </div>

              <div className="row g-3">
                <div className="col-md-6">
                  <label htmlFor="optionAInput" className="form-label small fw-semibold">
                    Option A <span className="text-danger">*</span>
                  </label>
                  <input
                    id="optionAInput"
                    name="optionA"
                    type="text"
                    className="form-control"
                    value={formValues.optionA}
                    onChange={handleChange}
                    disabled={saving}
                    required
                  />
                </div>
                <div className="col-md-6">
                  <label htmlFor="optionBInput" className="form-label small fw-semibold">
                    Option B <span className="text-danger">*</span>
                  </label>
                  <input
                    id="optionBInput"
                    name="optionB"
                    type="text"
                    className="form-control"
                    value={formValues.optionB}
                    onChange={handleChange}
                    disabled={saving}
                    required
                  />
                </div>
                <div className="col-md-6">
                  <label htmlFor="optionCInput" className="form-label small fw-semibold">
                    Option C <span className="text-danger">*</span>
                  </label>
                  <input
                    id="optionCInput"
                    name="optionC"
                    type="text"
                    className="form-control"
                    value={formValues.optionC}
                    onChange={handleChange}
                    disabled={saving}
                    required
                  />
                </div>
                <div className="col-md-6">
                  <label htmlFor="optionDInput" className="form-label small fw-semibold">
                    Option D <span className="text-danger">*</span>
                  </label>
                  <input
                    id="optionDInput"
                    name="optionD"
                    type="text"
                    className="form-control"
                    value={formValues.optionD}
                    onChange={handleChange}
                    disabled={saving}
                    required
                  />
                </div>
              </div>

              <div>
                <label htmlFor="explanationInput" className="form-label small fw-semibold">
                  Explanation (Optional)
                </label>
                <textarea
                  id="explanationInput"
                  name="explanation"
                  rows={2}
                  className="form-control"
                  placeholder="Optional explanation shown only after result publication"
                  value={formValues.explanation}
                  onChange={handleChange}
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
                {saving ? 'Saving...' : isEditing ? 'Update Question' : 'Add Question'}
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
