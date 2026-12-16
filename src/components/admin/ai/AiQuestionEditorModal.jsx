import { useState } from 'react';

/**
 * Admin modification modal for staged AI-generated questions.
 * Preserves Section 8 fields and marks is_admin_edited = true on save so background regeneration won't overwrite edits.
 */
export function AiQuestionEditorModal({ question, onClose, onSave }) {
  const [form, setForm] = useState({
    question_text: question.question_text || '',
    option_a: question.option_a || '',
    option_b: question.option_b || '',
    option_c: question.option_c || '',
    option_d: question.option_d || '',
    correct_option: question.correct_option || 'A',
    explanation: question.explanation || '',
    subject_name: question.subject_name || '',
    topic: question.topic || '',
    subtopic: question.subtopic || '',
    difficulty: question.difficulty || 'medium',
    question_category: question.question_category || 'conceptual',
    source_url: question.source_url || '',
  });
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  async function handleSubmit(event) {
    event.preventDefault();
    setError('');

    if (
      !form.question_text.trim() ||
      !form.option_a.trim() ||
      !form.option_b.trim() ||
      !form.option_c.trim() ||
      !form.option_d.trim() ||
      !form.explanation.trim()
    ) {
      setError('Question text, all four options, and detailed explanation are required.');
      return;
    }

    setSaving(true);
    try {
      await onSave({
        id: question.id,
        ...form,
        source_references: question.source_references,
        learning_references: question.learning_references,
      });
    } catch (err) {
      setError(err.message || 'Unable to save question changes.');
      setSaving(false);
    }
  }

  return (
    <div
      className="modal d-block bg-dark bg-opacity-50"
      tabIndex="-1"
      role="dialog"
      aria-modal="true"
      aria-labelledby="aiQuestionEditorTitle"
    >
      <div className="modal-dialog modal-lg modal-dialog-centered modal-dialog-scrollable">
        <div className="modal-content">
          <form onSubmit={handleSubmit}>
            <div className="modal-header">
              <div>
                <h2 className="modal-title h5 fw-bold mb-0" id="aiQuestionEditorTitle">
                  Edit Generated Question ({question.set_code.replace('_', ' ')} #
                  {question.question_number})
                </h2>
                <span className="small text-secondary">
                  Saving protects this question from being overwritten during set regeneration.
                </span>
              </div>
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
                <label htmlFor="aiEditText" className="form-label small fw-semibold">
                  Question Text
                </label>
                <textarea
                  id="aiEditText"
                  rows="3"
                  className="form-control"
                  value={form.question_text}
                  onChange={(e) => setForm((p) => ({ ...p, question_text: e.target.value }))}
                  disabled={saving}
                  required
                />
              </div>

              <div className="row g-2">
                {['a', 'b', 'c', 'd'].map((letter) => (
                  <div className="col-md-6" key={letter}>
                    <label
                      htmlFor={`aiEditOpt${letter.toUpperCase()}`}
                      className="form-label small fw-semibold"
                    >
                      Option {letter.toUpperCase()}
                    </label>
                    <input
                      id={`aiEditOpt${letter.toUpperCase()}`}
                      type="text"
                      className="form-control"
                      value={form[`option_${letter}`]}
                      onChange={(e) =>
                        setForm((p) => ({ ...p, [`option_${letter}`]: e.target.value }))
                      }
                      disabled={saving}
                      required
                    />
                  </div>
                ))}
              </div>

              <div className="row g-2">
                <div className="col-md-4">
                  <label htmlFor="aiEditCorrect" className="form-label small fw-semibold">
                    Correct Option
                  </label>
                  <select
                    id="aiEditCorrect"
                    className="form-select"
                    value={form.correct_option}
                    onChange={(e) => setForm((p) => ({ ...p, correct_option: e.target.value }))}
                    disabled={saving}
                  >
                    <option value="A">Option A</option>
                    <option value="B">Option B</option>
                    <option value="C">Option C</option>
                    <option value="D">Option D</option>
                  </select>
                </div>

                <div className="col-md-4">
                  <label htmlFor="aiEditDiff" className="form-label small fw-semibold">
                    Difficulty
                  </label>
                  <select
                    id="aiEditDiff"
                    className="form-select"
                    value={form.difficulty}
                    onChange={(e) => setForm((p) => ({ ...p, difficulty: e.target.value }))}
                    disabled={saving}
                  >
                    <option value="easy">Easy</option>
                    <option value="medium">Medium</option>
                    <option value="hard">Hard</option>
                  </select>
                </div>

                <div className="col-md-4">
                  <label htmlFor="aiEditCat" className="form-label small fw-semibold">
                    Category
                  </label>
                  <input
                    id="aiEditCat"
                    type="text"
                    className="form-control"
                    value={form.question_category}
                    onChange={(e) => setForm((p) => ({ ...p, question_category: e.target.value }))}
                    disabled={saving}
                  />
                </div>
              </div>

              <div className="row g-2">
                <div className="col-md-4">
                  <label htmlFor="aiEditSubject" className="form-label small fw-semibold">
                    Subject
                  </label>
                  <input
                    id="aiEditSubject"
                    type="text"
                    className="form-control"
                    value={form.subject_name}
                    onChange={(e) => setForm((p) => ({ ...p, subject_name: e.target.value }))}
                    disabled={saving}
                  />
                </div>
                <div className="col-md-4">
                  <label htmlFor="aiEditTopic" className="form-label small fw-semibold">
                    Topic
                  </label>
                  <input
                    id="aiEditTopic"
                    type="text"
                    className="form-control"
                    value={form.topic}
                    onChange={(e) => setForm((p) => ({ ...p, topic: e.target.value }))}
                    disabled={saving}
                  />
                </div>
                <div className="col-md-4">
                  <label htmlFor="aiEditSubtopic" className="form-label small fw-semibold">
                    Subtopic
                  </label>
                  <input
                    id="aiEditSubtopic"
                    type="text"
                    className="form-control"
                    value={form.subtopic}
                    onChange={(e) => setForm((p) => ({ ...p, subtopic: e.target.value }))}
                    disabled={saving}
                  />
                </div>
              </div>

              <div>
                <label htmlFor="aiEditSourceUrl" className="form-label small fw-semibold">
                  Source URL (Optional Verified Reference)
                </label>
                <input
                  id="aiEditSourceUrl"
                  type="url"
                  className="form-control"
                  value={form.source_url}
                  onChange={(e) => setForm((p) => ({ ...p, source_url: e.target.value }))}
                  disabled={saving}
                />
              </div>

              <div>
                <label htmlFor="aiEditExplanation" className="form-label small fw-semibold">
                  Detailed Explanation
                </label>
                <textarea
                  id="aiEditExplanation"
                  rows="3"
                  className="form-control"
                  value={form.explanation}
                  onChange={(e) => setForm((p) => ({ ...p, explanation: e.target.value }))}
                  disabled={saving}
                  required
                />
              </div>
            </div>

            <div className="modal-footer">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={onClose}
                disabled={saving}
              >
                Cancel
              </button>
              <button type="submit" className="btn btn-primary fw-semibold" disabled={saving}>
                {saving ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
