import { useState } from 'react';
import { StatusBadge } from '@/components/common/StatusBadge';

/**
 * Staff-only preview modal displaying the formatted question paper with optional answer key toggle.
 */
export function PaperPreviewModal({ quizSet, questions, loading, onClose }) {
  const [showAnswers, setShowAnswers] = useState(false);

  return (
    <div
      className="modal d-block bg-dark bg-opacity-50"
      tabIndex="-1"
      role="dialog"
      aria-modal="true"
      aria-labelledby="paperPreviewModalTitle"
    >
      <div className="modal-dialog modal-xl modal-dialog-centered modal-dialog-scrollable">
        <div className="modal-content">
          <div className="modal-header">
            <div>
              <h2 className="modal-title h5 fw-bold mb-0" id="paperPreviewModalTitle">
                Question Paper Preview — {quizSet.title} ({quizSet.code})
              </h2>
              <span className="small text-secondary">
                {questions.length} of {quizSet.total_questions} questions configured
              </span>
            </div>
            <button type="button" className="btn-close" aria-label="Close" onClick={onClose} />
          </div>

          <div className="modal-body d-flex flex-column gap-3">
            <div className="d-flex flex-wrap align-items-center justify-content-between gap-2 p-3 rounded-3 bg-light-subtle border">
              <div className="d-flex align-items-center gap-2">
                <StatusBadge
                  label={quizSet.is_active ? 'Active Set' : 'Inactive Set'}
                  variant={quizSet.is_active ? 'success' : 'neutral'}
                />
                <span className="small text-secondary">
                  {quizSet.description || 'College examination paper preview'}
                </span>
              </div>
              <div className="form-check form-switch mb-0">
                <input
                  id="previewAnswerToggle"
                  type="checkbox"
                  className="form-check-input"
                  checked={showAnswers}
                  onChange={(e) => setShowAnswers(e.target.checked)}
                />
                <label htmlFor="previewAnswerToggle" className="form-check-label small fw-semibold">
                  Show Answer Key &amp; Explanations
                </label>
              </div>
            </div>

            {loading ? (
              <div className="p-5 text-center text-secondary">Loading question paper...</div>
            ) : questions.length === 0 ? (
              <div className="p-5 text-center text-secondary">
                No questions added to {quizSet.title} yet.
              </div>
            ) : (
              <div className="d-flex flex-column gap-3">
                {questions.map((q, index) => {
                  const options = [
                    { key: 'A', text: q.option_a },
                    { key: 'B', text: q.option_b },
                    { key: 'C', text: q.option_c },
                    { key: 'D', text: q.option_d },
                  ];

                  return (
                    <article key={q.id} className="p-3 border rounded-3 bg-white">
                      <div className="d-flex align-items-start justify-content-between gap-2 mb-2">
                        <div className="fw-semibold text-dark">
                          <span className="text-primary me-2">Q{q.question_number || index + 1}.</span>
                          {q.question_text}
                        </div>
                        {!q.is_active ? <StatusBadge label="Inactive" variant="neutral" /> : null}
                      </div>

                      <div className="row g-2 small">
                        {options.map((opt) => {
                          const isCorrect = showAnswers && q.correct_option === opt.key;
                          return (
                            <div className="col-md-6" key={opt.key}>
                              <div
                                className={`p-2 rounded border ${
                                  isCorrect
                                    ? 'bg-success-subtle border-success text-success-emphasis fw-semibold'
                                    : 'bg-light-subtle'
                                }`}
                              >
                                <span className="fw-bold me-2">{opt.key}.</span>
                                {opt.text}
                              </div>
                            </div>
                          );
                        })}
                      </div>

                      {showAnswers && q.explanation ? (
                        <div className="mt-2 small text-secondary bg-light p-2 rounded">
                          <strong>Explanation:</strong> {q.explanation}
                        </div>
                      ) : null}
                    </article>
                  );
                })}
              </div>
            )}
          </div>

          <div className="modal-footer">
            <button type="button" className="btn btn-secondary" onClick={onClose}>
              Close Preview
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
