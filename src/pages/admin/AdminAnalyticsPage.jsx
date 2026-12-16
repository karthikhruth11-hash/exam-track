import { useCallback, useEffect, useState } from 'react';
import { AnalyticsChartsPanel } from '@/components/analytics/AnalyticsChartsPanel';
import { LeaderboardSection } from '@/components/analytics/LeaderboardSection';
import { PageHeader } from '@/components/common/PageHeader';
import { AdminLayout } from '@/components/layout/AdminLayout';
import {
  fetchAnalyticsExamSchedules,
  fetchExamLeaderboard,
  fetchPerformanceAnalytics,
} from '@/services/analyticsService';

/**
 * Staff Analytics & Leaderboard Console:
 * Set-wise and overall rankings, Recharts distributions/trends, and individual student performance.
 */
export function AdminAnalyticsPage() {
  const [schedules, setSchedules] = useState([]);
  const [selectedScheduleId, setSelectedScheduleId] = useState('');
  const [leaderboardSetCode, setLeaderboardSetCode] = useState('ALL');
  const [includeUnpublished, setIncludeUnpublished] = useState(false);

  const [analyticsState, setAnalyticsState] = useState({
    loading: true,
    error: '',
    data: null,
  });
  const [leaderboardState, setLeaderboardState] = useState({
    loading: true,
    error: '',
    rows: [],
  });

  const loadAnalyticsBundle = useCallback(
    async (scheduleId, setCode, showUnpublished) => {
      try {
        const [analytics, leaderboardRows] = await Promise.all([
          fetchPerformanceAnalytics({
            examScheduleId: scheduleId || null,
            includeUnpublished: showUnpublished,
          }),
          fetchExamLeaderboard({
            examScheduleId: scheduleId || null,
            quizSetCode: setCode,
          }),
        ]);
        setAnalyticsState({ loading: false, error: '', data: analytics });
        setLeaderboardState({ loading: false, error: '', rows: leaderboardRows });
      } catch (err) {
        const message = err.message || 'Unable to load analytics.';
        setAnalyticsState({ loading: false, error: message, data: null });
        setLeaderboardState({ loading: false, error: message, rows: [] });
      }
    },
    [],
  );

  useEffect(() => {
    let cancelled = false;
    fetchAnalyticsExamSchedules()
      .then((rows) => {
        if (cancelled) {
          return;
        }
        setSchedules(rows);
        const defaultId = rows.find((r) => Number(r.published_count) > 0)?.id || rows[0]?.id || '';
        setSelectedScheduleId(defaultId);
      })
      .catch((err) => {
        if (!cancelled) {
          setAnalyticsState({
            loading: false,
            error: err.message || 'Unable to load schedules.',
            data: null,
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      fetchPerformanceAnalytics({
        examScheduleId: selectedScheduleId || null,
        includeUnpublished,
      }),
      fetchExamLeaderboard({
        examScheduleId: selectedScheduleId || null,
        quizSetCode: leaderboardSetCode,
      }),
    ])
      .then(([analytics, leaderboardRows]) => {
        if (!cancelled) {
          setAnalyticsState({ loading: false, error: '', data: analytics });
          setLeaderboardState({ loading: false, error: '', rows: leaderboardRows });
        }
      })
      .catch((err) => {
        if (!cancelled) {
          const message = err.message || 'Unable to load analytics data.';
          setAnalyticsState({ loading: false, error: message, data: null });
          setLeaderboardState({ loading: false, error: message, rows: [] });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [selectedScheduleId, leaderboardSetCode, includeUnpublished]);

  async function handleRefresh() {
    setAnalyticsState((prev) => ({ ...prev, loading: true, error: '' }));
    setLeaderboardState((prev) => ({ ...prev, loading: true, error: '' }));
    await loadAnalyticsBundle(selectedScheduleId, leaderboardSetCode, includeUnpublished);
  }

  const studentPerformances = analyticsState.data?.studentPerformances || [];

  return (
    <AdminLayout>
      <div className="d-flex flex-column gap-4">
        <PageHeader
          eyebrow="Leaderboard & Analytics"
          title="Performance Analytics &amp; Rankings"
          description="Monitor average, highest, and lowest marks, Set A/B/C performance comparisons, accuracy breakdowns, and official leaderboards."
          actions={
            <button
              type="button"
              className="btn btn-outline-primary fw-semibold"
              onClick={handleRefresh}
              disabled={analyticsState.loading}
            >
              <i className="bi bi-arrow-clockwise me-2" aria-hidden="true" />
              Refresh Analytics
            </button>
          }
        />

        {/* Filter Toolbar */}
        <section className="surface-card p-3 p-md-4">
          <div className="row g-3 align-items-end">
            <div className="col-md-6">
              <label htmlFor="adminAnalyticsSchedule" className="form-label small fw-semibold mb-1">
                Examination Scope
              </label>
              <select
                id="adminAnalyticsSchedule"
                className="form-select"
                value={selectedScheduleId}
                onChange={(e) => setSelectedScheduleId(e.target.value)}
              >
                <option value="">All Examinations Combined</option>
                {schedules.map((sch) => (
                  <option key={sch.id} value={sch.id}>
                    {sch.title} ({sch.exam_date}) &middot; {sch.published_count} published /{' '}
                    {sch.evaluated_count} evaluated
                  </option>
                ))}
              </select>
            </div>

            <div className="col-md-6">
              <label htmlFor="adminAnalyticsScope" className="form-label small fw-semibold mb-1">
                Charts Result Scope (Leaderboard Always Uses Published Only)
              </label>
              <select
                id="adminAnalyticsScope"
                className="form-select"
                value={includeUnpublished ? 'all' : 'published'}
                onChange={(e) => setIncludeUnpublished(e.target.value === 'all')}
              >
                <option value="published">Published Results Only</option>
                <option value="all">All Evaluated Results (Include Unpublished)</option>
              </select>
            </div>
          </div>
        </section>

        {analyticsState.error ? (
          <div className="alert alert-danger mb-0" role="alert">
            {analyticsState.error}
          </div>
        ) : analyticsState.loading && !analyticsState.data ? (
          <div className="surface-card p-5 text-center text-secondary">
            Loading PostgreSQL analytics &amp; charts...
          </div>
        ) : (
          <AnalyticsChartsPanel
            analytics={analyticsState.data}
            scopeLabel={includeUnpublished ? 'All Evaluated' : 'Published Only'}
          />
        )}

        {/* Set-Wise & Overall Leaderboard */}
        <LeaderboardSection
          rows={leaderboardState.rows}
          activeSetCode={leaderboardSetCode}
          onSelectSetCode={setLeaderboardSetCode}
          loading={leaderboardState.loading}
          error={leaderboardState.error}
          showExamColumn={!selectedScheduleId}
        />

        {/* Individual Student Performance Summary (Staff Only) */}
        <section className="surface-card overflow-hidden">
          <div className="p-3 p-md-4 border-bottom bg-light-subtle d-flex flex-wrap align-items-center justify-content-between gap-2">
            <div>
              <h2 className="h5 fw-bold mb-0">Individual Student Performance Summary</h2>
              <span className="small text-secondary">
                Aggregated student marks, peak score, minimum score, and accuracy (no emails shown).
              </span>
            </div>
            <span className="small text-muted">{studentPerformances.length} student(s)</span>
          </div>

          {studentPerformances.length === 0 ? (
            <div className="p-4 text-secondary small">
              No student performance records available in this filter scope yet.
            </div>
          ) : (
            <div className="table-responsive">
              <table className="table table-clean mb-0 small">
                <thead>
                  <tr>
                    <th>Roll Number</th>
                    <th>Student Name</th>
                    <th>Exams</th>
                    <th>Average Marks</th>
                    <th>Highest Marks</th>
                    <th>Lowest Marks</th>
                    <th>Average %</th>
                    <th className="text-end">Correct %</th>
                  </tr>
                </thead>
                <tbody>
                  {studentPerformances.map((sp) => (
                    <tr key={sp.student_id}>
                      <td className="fw-bold text-primary">{sp.roll_number}</td>
                      <td className="fw-semibold text-dark">{sp.full_name}</td>
                      <td>{sp.exams_count}</td>
                      <td className="fw-bold text-dark">{sp.average_marks}</td>
                      <td className="text-success fw-semibold">{sp.highest_marks}</td>
                      <td className="text-warning-emphasis fw-semibold">{sp.lowest_marks}</td>
                      <td className="fw-semibold text-primary">{sp.average_percentage}%</td>
                      <td className="text-end fw-semibold text-success">{sp.correct_percentage}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </AdminLayout>
  );
}
