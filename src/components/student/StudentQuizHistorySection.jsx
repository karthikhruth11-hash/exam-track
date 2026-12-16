import { StatusBadge } from '@/components/common/StatusBadge';

const ATTEMPT_STATUS_META = {
  not_started: { label: 'Not Started', variant: 'neutral', icon: 'bi-dash-circle' },
  in_progress: { label: 'In Progress', variant: 'warning', icon: 'bi-hourglass-top' },
  submitted: { label: 'Submitted', variant: 'success', icon: 'bi-check-circle' },
  auto_submitted: { label: 'Auto-Submitted', variant: 'info', icon: 'bi-alarm' },
  expired: { label: 'Expired', variant: 'danger', icon: 'bi-x-circle' },
};

const RESULT_STATE_META = {
  published: { label: 'Published', variant: 'success', icon: 'bi-award-fill' },
  pending_publication: {
    label: 'Hidden Until Published',
    variant: 'warning',
    icon: 'bi-lock',
  },
  in_progress: { label: 'Attempt Active', variant: 'info', icon: 'bi-pencil-square' },
  expired: { label: 'Missed Window', variant: 'danger', icon: 'bi-slash-circle' },
  not_started: { label: 'Pending', variant: 'neutral', icon: 'bi-clock' },
};

function formatDateTime(value) {
  if (!value) {
    return '—';
  }
  return new Date(value).toLocaleString();
}

/**
 * Displays the student's complete chronological Quiz History without exposing un-published marks.
 */
export function StudentQuizHistorySection({ historyRows, loading, error }) {
  return (
    <section className="surface-card overflow-hidden">
      <div className="p-3 p-md-4 border-bottom bg-light-subtle d-flex flex-wrap align-items-center justify-content-between gap-2">
        <div>
          <h2 className="h5 fw-bold mb-0">Quiz History</h2>
          <span className="small text-secondary">
            Complete history of your assigned examinations, submissions, and result visibility.
          </span>
        </div>
        <StatusBadge
          label={`${historyRows.length} Record(s)`}
          variant="info"
          icon="bi-clock-history"
        />
      </div>

      {error ? (
        <div className="p-4 text-danger">{error}</div>
      ) : loading ? (
        <div className="p-4 text-secondary">Loading quiz history...</div>
      ) : historyRows.length === 0 ? (
        <div className="p-4 text-secondary">
          No quiz history recorded yet. Once an examination is assigned to you, its attempts and
          status appear here.
        </div>
      ) : (
        <div className="table-responsive">
          <table className="table table-clean mb-0 small">
            <thead>
              <tr>
                <th scope="col">Examination</th>
                <th scope="col">Paper</th>
                <th scope="col">Attempt</th>
                <th scope="col">Attempt Status</th>
                <th scope="col">Submitted At</th>
                <th scope="col">Result Status</th>
                <th scope="col" className="text-end">
                  Published Marks
                </th>
              </tr>
            </thead>
            <tbody>
              {historyRows.map((item) => {
                const attemptMeta =
                  ATTEMPT_STATUS_META[item.attempt_status] || ATTEMPT_STATUS_META.not_started;
                const resultMeta =
                  RESULT_STATE_META[item.student_result_state] || RESULT_STATE_META.not_started;

                return (
                  <tr key={item.history_key}>
                    <td>
                      <div className="fw-bold text-dark">{item.exam_title}</div>
                      <div className="text-muted">
                        Date: {item.exam_date} &middot; {item.duration_minutes} mins
                      </div>
                    </td>
                    <td>
                      <StatusBadge label={item.quiz_set_title} variant="info" />
                    </td>
                    <td>
                      {item.attempt_number ? (
                        <span className="fw-semibold">Attempt #{item.attempt_number}</span>
                      ) : (
                        <span className="text-muted">—</span>
                      )}
                    </td>
                    <td>
                      <StatusBadge
                        label={attemptMeta.label}
                        variant={attemptMeta.variant}
                        icon={attemptMeta.icon}
                      />
                    </td>
                    <td className="text-secondary">{formatDateTime(item.submitted_at)}</td>
                    <td>
                      <StatusBadge
                        label={resultMeta.label}
                        variant={resultMeta.variant}
                        icon={resultMeta.icon}
                      />
                    </td>
                    <td className="text-end">
                      {item.student_result_state === 'published' && item.marks_obtained !== null ? (
                        <div>
                          <span className="fw-bold text-success">
                            {item.marks_obtained} / {item.total_marks}
                          </span>
                          <div className="text-muted">{item.percentage}%</div>
                        </div>
                      ) : (
                        <span className="text-muted">Hidden</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
