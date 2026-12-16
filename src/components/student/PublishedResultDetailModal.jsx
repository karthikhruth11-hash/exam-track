import { useEffect, useState } from 'react';
import { StatusBadge } from '@/components/common/StatusBadge';
import { AiMistakeReviewModal } from '@/components/student/AiMistakeReviewModal';
import { fetchStudentPublishedResultDetail } from '@/services/resultService';

/**
 * Student-facing question-by-question breakdown shown strictly after teacher publication.
 */
export function PublishedResultDetailModal({ resultRow, onClose }) {
  const [state, setState] = useState({
    loading: true,
    error: '',
    items: [],
  });
  const [showAiCoach, setShowAiCoach] = useState(false);

  const incorrectCount = state.items.filter((i) => !i.is_correct).length;

  useEffect(() => {
    if (!resultRow?.exam_result_id) {
      return undefined;
    }

    let cancelled = false;
    fetchStudentPublishedResultDetail(resultRow.exam_result_id)
      .then((items) => {
        if (!cancelled) {
          setState({ loading: false, error: '', items });
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setState({
            loading: false,
            error: err.message || 'Unable to load result breakdown.',
            items: [],
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [resultRow?.exam_result_id]);

  return (
    <div
      className="modal d-block bg-dark bg-opacity-50"
      tabIndex="-1"
      role="dialog"
      aria-modal="true"
      aria-labelledby="publishedDetailTitle"
    >
      <div className="modal-dialog modal-xl modal-dialog-centered modal-dialog-scrollable">
        <div className="modal-content">
          <div className="modal-header">
            <div>
              <h2 className="modal-title h5 fw-bold mb-0" id="publishedDetailTitle">
                Published Result Review — {resultRow.exam_title} ({resultRow.quiz_set_title})
              </h2>
              <span className="small text-secondary">
                Score: {resultRow.marks_obtained} / {resultRow.total_marks} ({resultRow.percentage}
                %)
              </span>
            </div>
            <button type="button" className="btn-close" aria-label="Close" onClick={onClose} />
          </div>

          <div className="modal-body d-flex flex-column gap-3">
            {state.error ? (
              <div className="alert alert-danger py-2 small">{state.error}</div>
            ) : state.loading ? (
              <div className="p-4 text-center text-secondary">Loading published answer key...</div>
            ) : (
              state.items.map((item) => {
                const options = [
                  { key: 'A', text: item.option_a },
                  { key: 'B', text: item.option_b },
                  { key: 'C', text: item.option_c },
                  { key: 'D', text: item.option_d },
                ];

                return (
                  <article key={item.question_position} className="p-3 border rounded-3 bg-white">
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
                                <span className="badge text-bg-dark ms-2">Your Answer</span>
                              ) : null}
                              {isCorrectOpt ? (
                                <span className="badge text-bg-success ms-2">Correct</span>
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
              })
            )}
          </div>

          <div className="modal-footer d-flex flex-wrap justify-content-between gap-2">
            {incorrectCount > 0 ? (
              <button
                type="button"
                className="btn btn-primary fw-semibold"
                onClick={() => setShowAiCoach(true)}
              >
                <i className="bi bi-stars me-2" aria-hidden="true" />
                AI Mistake Review &amp; Practice ({incorrectCount})
              </button>
            ) : (
              <span />
            )}
            <button type="button" className="btn btn-secondary" onClick={onClose}>
              Close
            </button>
          </div>
        </div>
      </div>

      {showAiCoach ? (
        <AiMistakeReviewModal resultRow={resultRow} onClose={() => setShowAiCoach(false)} />
      ) : null}
    </div>
  );
}
