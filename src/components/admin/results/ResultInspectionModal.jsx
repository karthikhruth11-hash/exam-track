import { useEffect, useState } from 'react';
import { StatusBadge } from '@/components/common/StatusBadge';
import { inspectAttemptAnswers } from '@/services/resultService';

/**
 * Staff-only inspection modal displaying a student's question-by-question answers and evaluation.
 */
export function ResultInspectionModal({ resultRow, onClose }) {
  const [state, setState] = useState({
    loading: true,
    error: '',
    items: [],
  });

  useEffect(() => {
    if (!resultRow?.attempt_id) {
      return undefined;
    }

    let cancelled = false;
    inspectAttemptAnswers(resultRow.attempt_id)
      .then((items) => {
        if (!cancelled) {
          setState({ loading: false, error: '', items });
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setState({
            loading: false,
            error: err.message || 'Unable to load answer sheet.',
            items: [],
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [resultRow?.attempt_id]);

  return (
    <div
      className="modal d-block bg-dark bg-opacity-50"
      tabIndex="-1"
      role="dialog"
      aria-modal="true"
      aria-labelledby="resultInspectTitle"
    >
      <div className="modal-dialog modal-xl modal-dialog-centered modal-dialog-scrollable">
        <div className="modal-content">
          <div className="modal-header">
            <div>
              <h2 className="modal-title h5 fw-bold mb-0" id="resultInspectTitle">
                Result Inspection — {resultRow.full_name} ({resultRow.roll_number})
              </h2>
              <span className="small text-secondary">
                Paper: {resultRow.quiz_set_title} &middot; Score: {resultRow.marks_obtained} /{' '}
                {resultRow.total_marks} ({resultRow.percentage}%)
              </span>
            </div>
            <button type="button" className="btn-close" aria-label="Close" onClick={onClose} />
          </div>

          <div className="modal-body d-flex flex-column gap-3">
            <div className="row g-2 small text-center">
              <div className="col-3">
                <div className="p-2 rounded border bg-light-subtle">
                  <div className="text-secondary">Total</div>
                  <div className="h6 fw-bold mb-0">{resultRow.total_questions}</div>
                </div>
              </div>
              <div className="col-3">
                <div className="p-2 rounded border bg-success-subtle text-success-emphasis">
                  <div>Correct</div>
                  <div className="h6 fw-bold mb-0">{resultRow.correct_count}</div>
                </div>
              </div>
              <div className="col-3">
                <div className="p-2 rounded border bg-danger-subtle text-danger-emphasis">
                  <div>Incorrect</div>
                  <div className="h6 fw-bold mb-0">{resultRow.incorrect_count}</div>
                </div>
              </div>
              <div className="col-3">
                <div className="p-2 rounded border bg-secondary-subtle text-secondary-emphasis">
                  <div>Unanswered</div>
                  <div className="h6 fw-bold mb-0">{resultRow.unanswered_count}</div>
                </div>
              </div>
            </div>

            {state.error ? (
              <div className="alert alert-danger py-2 small">{state.error}</div>
            ) : state.loading ? (
              <div className="p-4 text-center text-secondary">Loading student responses...</div>
            ) : (
              <div className="d-flex flex-column gap-3">
                {state.items.map((item) => {
                  const options = [
                    { key: 'A', text: item.option_a },
                    { key: 'B', text: item.option_b },
                    { key: 'C', text: item.option_c },
                    { key: 'D', text: item.option_d },
                  ];

                  return (
                    <article key={item.question_id} className="p-3 border rounded-3 bg-white">
                      <div className="d-flex flex-wrap align-items-start justify-content-between gap-2 mb-2">
                        <div className="fw-semibold text-dark">
                          <span className="text-primary me-2">Q{item.question_position}.</span>
                          {item.question_text}
                        </div>
                        {item.selected_option === null ? (
                          <StatusBadge label="Unanswered" variant="neutral" />
                        ) : item.is_correct ? (
                          <StatusBadge label="Correct" variant="success" icon="bi-check-circle" />
                        ) : (
                          <StatusBadge label="Incorrect" variant="danger" icon="bi-x-circle" />
                        )}
                      </div>

                      <div className="row g-2 small">
                        {options.map((opt) => {
                          const isCorrectOpt = item.correct_option === opt.key;
                          const isSelectedOpt = item.selected_option === opt.key;

                          let boxClass = 'bg-light-subtle';
                          if (isCorrectOpt) {
                            boxClass = 'bg-success-subtle border-success text-success-emphasis fw-semibold';
                          } else if (isSelectedOpt) {
                            boxClass = 'bg-danger-subtle border-danger text-danger-emphasis fw-semibold';
                          }

                          return (
                            <div className="col-md-6" key={opt.key}>
                              <div className={`p-2 rounded border ${boxClass}`}>
                                <span className="fw-bold me-2">{opt.key}.</span>
                                {opt.text}
                                {isSelectedOpt ? (
                                  <span className="badge text-bg-dark ms-2">Selected</span>
                                ) : null}
                                {isCorrectOpt ? (
                                  <span className="badge text-bg-success ms-2">Answer</span>
                                ) : null}
                              </div>
                            </div>
                          );
                        })}
                      </div>

                      {item.explanation ? (
                        <div className="mt-2 small text-secondary bg-light p-2 rounded">
                          <strong>Explanation:</strong> {item.explanation}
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
              Close Inspection
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
