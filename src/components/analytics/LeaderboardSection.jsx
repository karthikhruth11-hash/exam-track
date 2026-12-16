import { StatusBadge } from '@/components/common/StatusBadge';

const LEADERBOARD_TABS = [
  { code: 'ALL', label: 'Overall' },
  { code: 'SET_A', label: 'Set A' },
  { code: 'SET_B', label: 'Set B' },
  { code: 'SET_C', label: 'Set C' },
];

function getRankBadgeClass(rank) {
  if (rank === 1) {
    return 'text-bg-warning text-dark';
  }
  if (rank === 2) {
    return 'text-bg-secondary';
  }
  if (rank === 3) {
    return 'text-bg-info text-dark';
  }
  return 'text-bg-light text-dark border';
}

/**
 * Set-wise (Set A, Set B, Set C) and Overall leaderboard sorted by highest marks and earliest submission time.
 * Never displays student email addresses.
 */
export function LeaderboardSection({
  rows,
  activeSetCode,
  onSelectSetCode,
  loading,
  error,
  showExamColumn = false,
}) {
  return (
    <section className="surface-card overflow-hidden">
      <div className="p-3 p-md-4 border-bottom bg-light-subtle d-flex flex-wrap align-items-center justify-content-between gap-3">
        <div>
          <h2 className="h5 fw-bold mb-0">Official Examination Leaderboard</h2>
          <span className="small text-secondary">
            Ranked by descending score using earliest submission timestamp as tie-breaker. Only
            published results appear; email addresses are hidden.
          </span>
        </div>

        <div className="btn-group btn-group-sm" role="group" aria-label="Leaderboard set selector">
          {LEADERBOARD_TABS.map((tab) => (
            <button
              key={tab.code}
              type="button"
              className={`btn fw-semibold ${
                activeSetCode === tab.code ? 'btn-primary' : 'btn-outline-primary'
              }`}
              onClick={() => onSelectSetCode(tab.code)}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {error ? (
        <div className="p-4 text-danger small">{error}</div>
      ) : loading ? (
        <div className="p-5 text-center text-secondary small">Loading leaderboard rankings...</div>
      ) : rows.length === 0 ? (
        <div className="p-5 text-center text-secondary small">
          No published results found for this selection yet. Results appear automatically once
          verified and marked <strong>Published</strong>.
        </div>
      ) : (
        <div className="table-responsive">
          <table className="table table-clean mb-0 small">
            <thead>
              <tr>
                <th scope="col" style={{ width: '80px' }}>
                  Rank
                </th>
                <th scope="col">Roll Number</th>
                <th scope="col">Student Name</th>
                {showExamColumn ? <th scope="col">Examination</th> : null}
                <th scope="col">Question Paper</th>
                <th scope="col">Score</th>
                <th scope="col">Percentage</th>
                <th scope="col" className="text-end">
                  Submission Date
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr
                  key={row.exam_result_id}
                  className={row.is_current_student ? 'table-primary' : undefined}
                >
                  <td>
                    <span className={`badge rounded-pill px-2 py-1 ${getRankBadgeClass(row.rank_position)}`}>
                      #{row.rank_position}
                    </span>
                  </td>
                  <td className="fw-bold text-primary">{row.roll_number}</td>
                  <td>
                    <span className="fw-semibold text-dark">{row.student_name}</span>
                    {row.is_current_student ? (
                      <span className="badge text-bg-primary ms-2">You</span>
                    ) : null}
                  </td>
                  {showExamColumn ? <td className="text-secondary">{row.exam_title}</td> : null}
                  <td>
                    <StatusBadge label={row.quiz_set_title} variant="info" />
                  </td>
                  <td className="fw-bold text-dark">
                    {row.marks_obtained} / {row.total_marks}
                  </td>
                  <td>
                    <span className="fw-semibold text-success">{row.percentage}%</span>
                  </td>
                  <td className="text-end text-secondary">
                    {new Date(row.submitted_at).toLocaleString()}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
