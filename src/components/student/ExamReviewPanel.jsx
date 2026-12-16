/**
 * Review Answers overview allowing quick inspection of every question before final submission.
 */
export function ExamReviewPanel({
  questions,
  answersMap,
  onJumpToQuestion,
  onCloseReview,
  onRequestSubmit,
}) {
  return (
    <section className="surface-card p-4">
      <div className="d-flex flex-column flex-sm-row align-items-sm-center justify-content-between gap-2 mb-3 pb-3 border-bottom">
        <div>
          <h2 className="h5 fw-bold mb-1">Review Your Answers</h2>
          <p className="text-secondary small mb-0">
            Click any question row below to return and change or mark an answer before final
            submission.
          </p>
        </div>
        <div className="d-flex gap-2">
          <button type="button" className="btn btn-outline-secondary btn-sm fw-semibold" onClick={onCloseReview}>
            Back to Question
          </button>
          <button type="button" className="btn btn-primary btn-sm fw-semibold" onClick={onRequestSubmit}>
            Proceed to Submit
          </button>
        </div>
      </div>

      <div className="table-responsive">
        <table className="table table-clean mb-0 small">
          <thead>
            <tr>
              <th scope="col" style={{ width: '60px' }}>
                Q#
              </th>
              <th scope="col">Question</th>
              <th scope="col" style={{ width: '160px' }}>
                Status
              </th>
              <th scope="col" className="text-end" style={{ width: '100px' }}>
                Action
              </th>
            </tr>
          </thead>
          <tbody>
            {questions.map((q, idx) => {
              const ans = answersMap[q.question_id];
              const isAnswered = Boolean(ans?.selected_option);
              const isMarked = Boolean(ans?.is_marked_for_review);

              const selectedOptionObj = isAnswered
                ? q.options.find((opt) => opt.option_key === ans.selected_option)
                : null;

              return (
                <tr key={q.question_id}>
                  <td className="fw-bold text-primary">{idx + 1}</td>
                  <td>
                    <div className="fw-semibold text-dark">{q.question_text}</div>
                    {selectedOptionObj ? (
                      <div className="text-success small mt-1">
                        Selected ({selectedOptionObj.display_label}): {selectedOptionObj.text}
                      </div>
                    ) : null}
                  </td>
                  <td>
                    {isMarked ? (
                      <span className="badge bg-warning-subtle text-warning-emphasis border border-warning-subtle">
                        Marked for Review
                      </span>
                    ) : isAnswered ? (
                      <span className="badge bg-success-subtle text-success-emphasis border border-success-subtle">
                        Answered
                      </span>
                    ) : (
                      <span className="badge bg-secondary-subtle text-secondary-emphasis border border-secondary-subtle">
                        Unanswered
                      </span>
                    )}
                  </td>
                  <td className="text-end">
                    <button
                      type="button"
                      className="btn btn-sm btn-outline-primary"
                      onClick={() => onJumpToQuestion(idx)}
                    >
                      Open
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
