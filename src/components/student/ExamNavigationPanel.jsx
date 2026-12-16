/**
 * Numbered question palette showing Answered, Unanswered, Marked for Review, and Current states.
 */
export function ExamNavigationPanel({
  questions,
  answersMap,
  currentIndex,
  onSelectQuestion,
}) {
  return (
    <aside className="surface-card p-3 p-md-4" aria-label="Question Navigation Panel">
      <h2 className="h6 fw-bold mb-3">Question Navigator</h2>

      <div className="exam-nav-grid mb-3">
        {questions.map((q, idx) => {
          const ans = answersMap[q.question_id];
          const isAnswered = Boolean(ans?.selected_option);
          const isMarked = Boolean(ans?.is_marked_for_review);
          const isCurrent = idx === currentIndex;

          const stateClass = isMarked ? 'marked' : isAnswered ? 'answered' : '';
          return (
            <button
              key={q.question_id}
              type="button"
              className={`exam-nav-btn ${stateClass} ${isCurrent ? 'current' : ''}`}
              onClick={() => onSelectQuestion(idx)}
              aria-label={`Question ${idx + 1}${isAnswered ? ', answered' : ', unanswered'}${
                isMarked ? ', marked for review' : ''
              }`}
              aria-current={isCurrent ? 'step' : undefined}
            >
              {idx + 1}
            </button>
          );
        })}
      </div>

      <div className="d-flex flex-column gap-2 small text-secondary border-top pt-3">
        <div className="d-flex align-items-center gap-2">
          <span
            className="d-inline-block rounded"
            style={{ width: 14, height: 14, backgroundColor: '#ecfdf5', border: '1.5px solid #059669' }}
          />
          <span>Answered</span>
        </div>
        <div className="d-flex align-items-center gap-2">
          <span
            className="d-inline-block rounded"
            style={{ width: 14, height: 14, backgroundColor: '#ffffff', border: '1.5px solid #cbd5e1' }}
          />
          <span>Unanswered</span>
        </div>
        <div className="d-flex align-items-center gap-2">
          <span
            className="d-inline-block rounded"
            style={{ width: 14, height: 14, backgroundColor: '#fffbeb', border: '1.5px solid #d97706' }}
          />
          <span>Marked for Review</span>
        </div>
      </div>
    </aside>
  );
}
