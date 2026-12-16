import { StatusBadge } from '@/components/common/StatusBadge';

/**
 * Displays real-time pending/completed KPI cards and published performance summary for an approved student.
 */
export function StudentPerformanceSummary({
  exams,
  publishedResults,
  quizHistory,
  nowMs,
}) {
  const pendingCount = exams.filter((exam) => {
    const attemptsUsed = Number(exam.attempts_used || 0);
    const maxAttempts = Number(exam.max_attempts || 1);
    const endMs = new Date(exam.ends_at).getTime();
    if (exam.latest_attempt_status === 'in_progress') {
      return true;
    }
    const isSubmitted =
      exam.latest_attempt_status === 'submitted' ||
      exam.latest_attempt_status === 'auto_submitted';
    return !isSubmitted && attemptsUsed < maxAttempts && nowMs <= endMs;
  }).length;

  const completedAttempts = quizHistory.filter(
    (item) =>
      item.attempt_status === 'submitted' || item.attempt_status === 'auto_submitted',
  );
  const completedCount = completedAttempts.length;
  const awaitingPublicationCount = completedAttempts.filter(
    (item) => item.student_result_state === 'pending_publication',
  ).length;

  const publishedCount = publishedResults.length;
  const averagePercentage =
    publishedCount > 0
      ? (
          publishedResults.reduce((acc, r) => acc + Number(r.percentage || 0), 0) /
          publishedCount
        ).toFixed(2)
      : null;

  const highestResult =
    publishedCount > 0
      ? publishedResults.reduce((best, curr) =>
          Number(curr.percentage || 0) > Number(best.percentage || 0) ? curr : best,
        )
      : null;

  const latestResult = publishedCount > 0 ? publishedResults[0] : null;

  const totals = publishedResults.reduce(
    (acc, r) => ({
      questions: acc.questions + Number(r.total_questions || 0),
      correct: acc.correct + Number(r.correct_count || 0),
      incorrect: acc.incorrect + Number(r.incorrect_count || 0),
      unanswered: acc.unanswered + Number(r.unanswered_count || 0),
    }),
    { questions: 0, correct: 0, incorrect: 0, unanswered: 0 },
  );

  const overallAccuracy =
    totals.questions > 0 ? Math.round((totals.correct / totals.questions) * 100) : 0;

  return (
    <div className="d-flex flex-column gap-3">
      {/* KPI Cards */}
      <div className="row g-3">
        <div className="col-6 col-lg-3">
          <div className="surface-card p-3 h-100 d-flex flex-column justify-content-between">
            <div className="d-flex align-items-center justify-content-between mb-2">
              <span className="small text-secondary fw-semibold">Pending Examinations</span>
              <i className="bi bi-hourglass-split text-warning-emphasis" aria-hidden="true" />
            </div>
            <div className="h3 fw-bold text-dark mb-0">{pendingCount}</div>
            <div className="small text-muted mt-1">Open or upcoming</div>
          </div>
        </div>

        <div className="col-6 col-lg-3">
          <div className="surface-card p-3 h-100 d-flex flex-column justify-content-between">
            <div className="d-flex align-items-center justify-content-between mb-2">
              <span className="small text-secondary fw-semibold">Completed Examinations</span>
              <i className="bi bi-check2-square text-primary" aria-hidden="true" />
            </div>
            <div className="h3 fw-bold text-dark mb-0">{completedCount}</div>
            <div className="small text-muted mt-1">
              {awaitingPublicationCount > 0
                ? `${awaitingPublicationCount} awaiting result`
                : 'Submitted attempts'}
            </div>
          </div>
        </div>

        <div className="col-6 col-lg-3">
          <div className="surface-card p-3 h-100 d-flex flex-column justify-content-between">
            <div className="d-flex align-items-center justify-content-between mb-2">
              <span className="small text-secondary fw-semibold">Published Marks</span>
              <i className="bi bi-award-fill text-success" aria-hidden="true" />
            </div>
            <div className="h3 fw-bold text-dark mb-0">{publishedCount}</div>
            <div className="small text-muted mt-1">Officially released</div>
          </div>
        </div>

        <div className="col-6 col-lg-3">
          <div className="surface-card p-3 h-100 d-flex flex-column justify-content-between">
            <div className="d-flex align-items-center justify-content-between mb-2">
              <span className="small text-secondary fw-semibold">Average Score</span>
              <i className="bi bi-graph-up-arrow text-success" aria-hidden="true" />
            </div>
            <div className="h3 fw-bold text-success mb-0">
              {averagePercentage !== null ? `${averagePercentage}%` : '—'}
            </div>
            <div className="small text-muted mt-1">Across published results</div>
          </div>
        </div>
      </div>

      {/* Detailed Performance Summary Card */}
      <section className="surface-card p-4">
        <div className="d-flex flex-wrap align-items-center justify-content-between gap-2 mb-3">
          <div>
            <h2 className="h5 fw-bold mb-0">Performance Summary</h2>
            <span className="small text-secondary">
              Computed strictly from your officially published examination results.
            </span>
          </div>
          <StatusBadge
            label={publishedCount > 0 ? `${publishedCount} Evaluated & Published` : 'No Published Marks Yet'}
            variant={publishedCount > 0 ? 'success' : 'neutral'}
            icon="bi-bar-chart-steps"
          />
        </div>

        {publishedCount === 0 ? (
          <div className="p-3 rounded-3 bg-light-subtle border small text-secondary mb-0">
            {completedCount > 0
              ? `You have ${completedCount} completed attempt(s). Your performance metrics will update once your teacher verifies and publishes your results.`
              : 'Complete an assigned examination and wait for teacher publication to view your performance summary.'}
          </div>
        ) : (
          <div className="row g-3 align-items-center">
            <div className="col-md-4">
              <div className="p-3 rounded-3 bg-light-subtle border h-100">
                <div className="small text-secondary mb-1">Highest Score</div>
                <div className="fs-5 fw-bold text-primary">
                  {highestResult.marks_obtained} / {highestResult.total_marks} (
                  {highestResult.percentage}%)
                </div>
                <div className="small text-muted text-truncate">
                  {highestResult.exam_title} &middot; {highestResult.quiz_set_title}
                </div>
              </div>
            </div>

            <div className="col-md-4">
              <div className="p-3 rounded-3 bg-light-subtle border h-100">
                <div className="small text-secondary mb-1">Latest Published Exam</div>
                <div className="fs-5 fw-bold text-dark">
                  {latestResult.marks_obtained} / {latestResult.total_marks} (
                  {latestResult.percentage}%)
                </div>
                <div className="small text-muted text-truncate">
                  {latestResult.exam_title} &middot; {latestResult.quiz_set_title}
                </div>
              </div>
            </div>

            <div className="col-md-4">
              <div className="p-3 rounded-3 bg-light-subtle border h-100">
                <div className="d-flex justify-content-between small mb-1">
                  <span className="text-secondary">Overall Question Accuracy</span>
                  <span className="fw-bold text-success">{overallAccuracy}%</span>
                </div>
                <div className="progress mb-2" style={{ height: '8px' }}>
                  <div
                    className="progress-bar bg-success"
                    role="progressbar"
                    style={{ width: `${overallAccuracy}%` }}
                    aria-valuenow={overallAccuracy}
                    aria-valuemin="0"
                    aria-valuemax="100"
                  />
                </div>
                <div className="small text-muted">
                  <span className="text-success fw-semibold">{totals.correct}</span> correct &middot;{' '}
                  <span className="text-danger fw-semibold">{totals.incorrect}</span> wrong &middot;{' '}
                  {totals.unanswered} skipped
                </div>
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
