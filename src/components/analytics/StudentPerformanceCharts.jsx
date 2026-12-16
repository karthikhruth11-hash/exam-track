import {
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { StatusBadge } from '@/components/common/StatusBadge';

const SLICE_COLORS = ['#16a34a', '#dc2626', '#94a3b8'];

/**
 * Displays an individual student's performance metrics, Recharts progress chart, accuracy breakdown, and history.
 */
export function StudentPerformanceCharts({ individualSummary, individualHistory }) {
  const totalExams = Number(individualSummary?.total_exams || 0);
  const accuracySlices = [
    { name: 'Correct', value: Number(individualSummary?.correct_count || 0) },
    { name: 'Incorrect', value: Number(individualSummary?.incorrect_count || 0) },
    { name: 'Unanswered', value: Number(individualSummary?.unanswered_count || 0) },
  ].filter((item) => item.value > 0);

  return (
    <div className="d-flex flex-column gap-4">
      <div className="row g-3">
        <div className="col-6 col-md-4 col-xl-2">
          <div className="surface-card p-3 h-100">
            <div className="small text-secondary fw-semibold">Published Exams</div>
            <div className="h4 fw-bold text-dark mb-0 mt-1">{totalExams}</div>
          </div>
        </div>
        <div className="col-6 col-md-4 col-xl-2">
          <div className="surface-card p-3 h-100">
            <div className="small text-secondary fw-semibold">Your Avg Marks</div>
            <div className="h4 fw-bold text-primary mb-0 mt-1">
              {individualSummary?.average_marks ?? 0}
            </div>
            <div className="small text-muted">{individualSummary?.average_percentage ?? 0}%</div>
          </div>
        </div>
        <div className="col-6 col-md-4 col-xl-2">
          <div className="surface-card p-3 h-100">
            <div className="small text-secondary fw-semibold">Highest Marks</div>
            <div className="h4 fw-bold text-success mb-0 mt-1">
              {individualSummary?.highest_marks ?? 0}
            </div>
          </div>
        </div>
        <div className="col-6 col-md-4 col-xl-2">
          <div className="surface-card p-3 h-100">
            <div className="small text-secondary fw-semibold">Lowest Marks</div>
            <div className="h4 fw-bold text-warning-emphasis mb-0 mt-1">
              {individualSummary?.lowest_marks ?? 0}
            </div>
          </div>
        </div>
        <div className="col-6 col-md-4 col-xl-2">
          <div className="surface-card p-3 h-100">
            <div className="small text-secondary fw-semibold">Correct %</div>
            <div className="h4 fw-bold text-success mb-0 mt-1">
              {individualSummary?.correct_percentage ?? 0}%
            </div>
          </div>
        </div>
        <div className="col-6 col-md-4 col-xl-2">
          <div className="surface-card p-3 h-100">
            <div className="small text-secondary fw-semibold">Incorrect %</div>
            <div className="h4 fw-bold text-danger mb-0 mt-1">
              {individualSummary?.incorrect_percentage ?? 0}%
            </div>
          </div>
        </div>
      </div>

      {totalExams === 0 ? (
        <div className="surface-card p-4 text-secondary small">
          Your personal performance charts and history will appear here once at least one of your
          examinations is published.
        </div>
      ) : (
        <>
          <div className="row g-4">
            <div className="col-lg-8">
              <section className="surface-card p-3 p-md-4 h-100">
                <div className="mb-3">
                  <h3 className="h6 fw-bold mb-0">My Examination Score Progression</h3>
                  <span className="small text-secondary">
                    Your percentage compared with the class published average across exams
                  </span>
                </div>
                <div style={{ width: '100%', height: 270 }}>
                  <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                    <LineChart
                      data={individualHistory}
                      margin={{ top: 10, right: 16, left: -10, bottom: 5 }}
                    >
                      <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                      <XAxis dataKey="exam_title" tick={{ fontSize: 11 }} />
                      <YAxis domain={[0, 100]} tick={{ fontSize: 12 }} />
                      <Tooltip />
                      <Legend wrapperStyle={{ fontSize: 12 }} />
                      <Line
                        type="monotone"
                        dataKey="percentage"
                        name="Your Score %"
                        stroke="#16a34a"
                        strokeWidth={2.5}
                        dot={{ r: 4 }}
                      />
                      <Line
                        type="monotone"
                        dataKey="class_average_percentage"
                        name="Class Average %"
                        stroke="#2563eb"
                        strokeDasharray="4 4"
                        strokeWidth={2}
                        dot={{ r: 3 }}
                      />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </section>
            </div>

            <div className="col-lg-4">
              <section className="surface-card p-3 p-md-4 h-100">
                <div className="mb-3">
                  <h3 className="h6 fw-bold mb-0">Your Answer Breakdown</h3>
                  <span className="small text-secondary">
                    Across {individualSummary?.total_questions || 0} published questions
                  </span>
                </div>
                <div style={{ width: '100%', height: 240 }}>
                  <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                    <PieChart>
                      <Pie
                        data={accuracySlices}
                        dataKey="value"
                        nameKey="name"
                        cx="50%"
                        cy="50%"
                        innerRadius={50}
                        outerRadius={78}
                        paddingAngle={3}
                      >
                        {accuracySlices.map((entry, idx) => (
                          <Cell key={entry.name} fill={SLICE_COLORS[idx % SLICE_COLORS.length]} />
                        ))}
                      </Pie>
                      <Tooltip />
                      <Legend wrapperStyle={{ fontSize: 12 }} />
                    </PieChart>
                  </ResponsiveContainer>
                </div>
              </section>
            </div>
          </div>

          <section className="surface-card overflow-hidden">
            <div className="p-3 border-bottom bg-light-subtle d-flex justify-content-between align-items-center">
              <h3 className="h6 fw-bold mb-0">Individual Examination History</h3>
              <StatusBadge label={`${individualHistory.length} Published`} variant="success" />
            </div>
            <div className="table-responsive">
              <table className="table table-clean mb-0 small">
                <thead>
                  <tr>
                    <th>Examination</th>
                    <th>Paper</th>
                    <th>Marks</th>
                    <th>Your %</th>
                    <th>Class Avg %</th>
                    <th>Accuracy</th>
                    <th className="text-end">Submitted At</th>
                  </tr>
                </thead>
                <tbody>
                  {individualHistory.map((row) => (
                    <tr key={row.exam_result_id}>
                      <td>
                        <div className="fw-bold text-dark">{row.exam_title}</div>
                        <div className="text-muted">{row.exam_date}</div>
                      </td>
                      <td>
                        <StatusBadge label={row.quiz_set_title} variant="info" />
                      </td>
                      <td className="fw-bold text-dark">
                        {row.marks_obtained} / {row.total_marks}
                      </td>
                      <td className="fw-bold text-success">{row.percentage}%</td>
                      <td className="text-secondary">{row.class_average_percentage}%</td>
                      <td>
                        <span className="text-success fw-semibold">{row.correct_count}C</span>{' '}
                        &middot;{' '}
                        <span className="text-danger fw-semibold">{row.incorrect_count}W</span>{' '}
                        &middot;{' '}
                        <span className="text-muted">{row.unanswered_count}U</span>
                      </td>
                      <td className="text-end text-secondary">
                        {new Date(row.submitted_at).toLocaleString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
