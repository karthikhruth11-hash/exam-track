import {
  Bar,
  BarChart,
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

const ACCURACY_COLORS = ['#16a34a', '#dc2626', '#94a3b8'];

/**
 * Shared aggregate analytics dashboard using Recharts:
 * average/highest/lowest marks, Set-wise performance, accuracy breakdown, score distribution, and exam trend.
 */
export function AnalyticsChartsPanel({ analytics, scopeLabel = 'Published Results' }) {
  const summary = analytics?.summary || {};
  const setWise = analytics?.setWise || [];
  const scoreDistribution = analytics?.scoreDistribution || [];
  const examTrend = analytics?.examTrend || [];

  const totalResults = Number(summary.total_results || 0);
  const accuracyPieData = [
    { name: 'Correct', value: Number(summary.correct_count || 0), pct: summary.correct_percentage || 0 },
    { name: 'Incorrect', value: Number(summary.incorrect_count || 0), pct: summary.incorrect_percentage || 0 },
    { name: 'Unanswered', value: Number(summary.unanswered_count || 0), pct: summary.unanswered_percentage || 0 },
  ].filter((item) => item.value > 0);

  return (
    <div className="d-flex flex-column gap-4">
      {/* KPI Summary Strip */}
      <div className="row g-3">
        <div className="col-6 col-md-4 col-xl-2">
          <div className="surface-card p-3 h-100">
            <div className="small text-secondary fw-semibold">Results Count</div>
            <div className="h4 fw-bold text-dark mb-0 mt-1">{totalResults}</div>
            <div className="small text-muted">{scopeLabel}</div>
          </div>
        </div>
        <div className="col-6 col-md-4 col-xl-2">
          <div className="surface-card p-3 h-100">
            <div className="small text-secondary fw-semibold">Average Marks</div>
            <div className="h4 fw-bold text-primary mb-0 mt-1">{summary.average_marks ?? 0}</div>
            <div className="small text-muted">{summary.average_percentage ?? 0}% avg</div>
          </div>
        </div>
        <div className="col-6 col-md-4 col-xl-2">
          <div className="surface-card p-3 h-100">
            <div className="small text-secondary fw-semibold">Highest Marks</div>
            <div className="h4 fw-bold text-success mb-0 mt-1">{summary.highest_marks ?? 0}</div>
            <div className="small text-muted">{summary.highest_percentage ?? 0}% peak</div>
          </div>
        </div>
        <div className="col-6 col-md-4 col-xl-2">
          <div className="surface-card p-3 h-100">
            <div className="small text-secondary fw-semibold">Lowest Marks</div>
            <div className="h4 fw-bold text-warning-emphasis mb-0 mt-1">
              {summary.lowest_marks ?? 0}
            </div>
            <div className="small text-muted">{summary.lowest_percentage ?? 0}% min</div>
          </div>
        </div>
        <div className="col-6 col-md-4 col-xl-2">
          <div className="surface-card p-3 h-100">
            <div className="small text-secondary fw-semibold">Correct Answers</div>
            <div className="h4 fw-bold text-success mb-0 mt-1">
              {summary.correct_percentage ?? 0}%
            </div>
            <div className="small text-muted">{summary.correct_count ?? 0} questions</div>
          </div>
        </div>
        <div className="col-6 col-md-4 col-xl-2">
          <div className="surface-card p-3 h-100">
            <div className="small text-secondary fw-semibold">Incorrect Answers</div>
            <div className="h4 fw-bold text-danger mb-0 mt-1">
              {summary.incorrect_percentage ?? 0}%
            </div>
            <div className="small text-muted">{summary.incorrect_count ?? 0} questions</div>
          </div>
        </div>
      </div>

      {totalResults === 0 ? (
        <div className="surface-card p-4 text-secondary small">
          No result data available yet for charts. Charts populate automatically once examination
          results are published.
        </div>
      ) : (
        <>
          <div className="row g-4">
            {/* Set-wise Performance Chart */}
            <div className="col-lg-7">
              <section className="surface-card p-3 p-md-4 h-100">
                <div className="d-flex justify-content-between align-items-center mb-3">
                  <div>
                    <h3 className="h6 fw-bold mb-0">Set-Wise Performance (Set A, B &amp; C)</h3>
                    <span className="small text-secondary">
                      Comparison of average, highest, and lowest marks across question sets
                    </span>
                  </div>
                </div>
                <div style={{ width: '100%', height: 280 }}>
                  <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                    <BarChart data={setWise} margin={{ top: 10, right: 16, left: -10, bottom: 5 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                      <XAxis dataKey="title" tick={{ fontSize: 12 }} />
                      <YAxis tick={{ fontSize: 12 }} />
                      <Tooltip />
                      <Legend wrapperStyle={{ fontSize: 12 }} />
                      <Bar dataKey="average_marks" name="Average Marks" fill="#2563eb" radius={[4, 4, 0, 0]} />
                      <Bar dataKey="highest_marks" name="Highest Marks" fill="#16a34a" radius={[4, 4, 0, 0]} />
                      <Bar dataKey="lowest_marks" name="Lowest Marks" fill="#f59e0b" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </section>
            </div>

            {/* Answer Accuracy Breakdown Pie Chart */}
            <div className="col-lg-5">
              <section className="surface-card p-3 p-md-4 h-100">
                <div className="mb-3">
                  <h3 className="h6 fw-bold mb-0">Answer Accuracy Distribution</h3>
                  <span className="small text-secondary">
                    Correct vs incorrect vs unanswered percentage breakdown
                  </span>
                </div>
                <div style={{ width: '100%', height: 240 }}>
                  <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                    <PieChart>
                      <Pie
                        data={accuracyPieData}
                        dataKey="value"
                        nameKey="name"
                        cx="50%"
                        cy="50%"
                        innerRadius={52}
                        outerRadius={82}
                        paddingAngle={3}
                      >
                        {accuracyPieData.map((entry, idx) => (
                          <Cell
                            key={entry.name}
                            fill={ACCURACY_COLORS[idx % ACCURACY_COLORS.length]}
                          />
                        ))}
                      </Pie>
                      <Tooltip formatter={(value, name, item) => [`${value} (${item.payload.pct}%)`, name]} />
                      <Legend wrapperStyle={{ fontSize: 12 }} />
                    </PieChart>
                  </ResponsiveContainer>
                </div>
                <div className="d-flex justify-content-around small text-center border-top pt-2 mt-1">
                  <div>
                    <span className="fw-bold text-success">{summary.correct_percentage}%</span>{' '}
                    Correct
                  </div>
                  <div>
                    <span className="fw-bold text-danger">{summary.incorrect_percentage}%</span>{' '}
                    Incorrect
                  </div>
                  <div>
                    <span className="fw-bold text-secondary">{summary.unanswered_percentage}%</span>{' '}
                    Skipped
                  </div>
                </div>
              </section>
            </div>
          </div>

          <div className="row g-4">
            {/* Score Bracket Distribution */}
            <div className="col-lg-6">
              <section className="surface-card p-3 p-md-4 h-100">
                <div className="mb-3">
                  <h3 className="h6 fw-bold mb-0">Percentage Score Distribution</h3>
                  <span className="small text-secondary">
                    Number of student attempts across score percentage bands
                  </span>
                </div>
                <div style={{ width: '100%', height: 260 }}>
                  <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                    <BarChart
                      data={scoreDistribution}
                      margin={{ top: 10, right: 16, left: -15, bottom: 5 }}
                    >
                      <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                      <XAxis dataKey="bracket" tick={{ fontSize: 12 }} />
                      <YAxis allowDecimals={false} tick={{ fontSize: 12 }} />
                      <Tooltip />
                      <Bar dataKey="students" name="Attempts" fill="#0f766e" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </section>
            </div>

            {/* Examination History Trend */}
            <div className="col-lg-6">
              <section className="surface-card p-3 p-md-4 h-100">
                <div className="mb-3">
                  <h3 className="h6 fw-bold mb-0">Examination Average Trend</h3>
                  <span className="small text-secondary">
                    Average percentage scored across chronological examinations
                  </span>
                </div>
                <div style={{ width: '100%', height: 260 }}>
                  <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                    <LineChart data={examTrend} margin={{ top: 10, right: 16, left: -10, bottom: 5 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                      <XAxis dataKey="exam_title" tick={{ fontSize: 11 }} />
                      <YAxis domain={[0, 100]} tick={{ fontSize: 12 }} />
                      <Tooltip />
                      <Legend wrapperStyle={{ fontSize: 12 }} />
                      <Line
                        type="monotone"
                        dataKey="average_percentage"
                        name="Average %"
                        stroke="#2563eb"
                        strokeWidth={2.5}
                        dot={{ r: 4 }}
                      />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </section>
            </div>
          </div>

          {/* Set-Wise Summary Table */}
          <section className="surface-card overflow-hidden">
            <div className="p-3 border-bottom bg-light-subtle d-flex justify-content-between align-items-center">
              <h3 className="h6 fw-bold mb-0">Set-Wise Statistical Breakdown</h3>
              <StatusBadge label="Set A · Set B · Set C" variant="info" />
            </div>
            <div className="table-responsive">
              <table className="table table-clean mb-0 small">
                <thead>
                  <tr>
                    <th>Question Paper</th>
                    <th>Submissions</th>
                    <th>Average Marks</th>
                    <th>Highest Marks</th>
                    <th>Lowest Marks</th>
                    <th>Average %</th>
                    <th>Correct %</th>
                    <th>Incorrect %</th>
                  </tr>
                </thead>
                <tbody>
                  {setWise.map((row) => (
                    <tr key={row.code}>
                      <td>
                        <StatusBadge label={row.title} variant="info" />
                      </td>
                      <td className="fw-semibold">{row.submissions}</td>
                      <td className="fw-bold text-primary">{row.average_marks}</td>
                      <td className="text-success fw-semibold">{row.highest_marks}</td>
                      <td className="text-warning-emphasis fw-semibold">{row.lowest_marks}</td>
                      <td className="fw-semibold">{row.average_percentage}%</td>
                      <td className="text-success fw-semibold">{row.correct_percentage}%</td>
                      <td className="text-danger fw-semibold">{row.incorrect_percentage}%</td>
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
