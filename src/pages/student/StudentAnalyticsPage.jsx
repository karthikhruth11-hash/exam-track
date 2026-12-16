import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AnalyticsChartsPanel } from '@/components/analytics/AnalyticsChartsPanel';
import { LeaderboardSection } from '@/components/analytics/LeaderboardSection';
import { StudentPerformanceCharts } from '@/components/analytics/StudentPerformanceCharts';
import { PageHeader } from '@/components/common/PageHeader';
import { useAuth } from '@/hooks/useAuth';
import {
  fetchAnalyticsExamSchedules,
  fetchExamLeaderboard,
  fetchPerformanceAnalytics,
} from '@/services/analyticsService';

/**
 * Student Performance Analytics & Published Leaderboard Page.
 * Strictly displays only published results and never exposes student email addresses.
 */
export function StudentAnalyticsPage() {
  const { studentProfile } = useAuth();
  const isApproved = studentProfile?.status === 'approved';

  const [schedules, setSchedules] = useState([]);
  const [selectedScheduleId, setSelectedScheduleId] = useState('');
  const [leaderboardSetCode, setLeaderboardSetCode] = useState('ALL');

  const [analyticsState, setAnalyticsState] = useState({
    loading: false,
    error: '',
    data: null,
  });
  const [leaderboardState, setLeaderboardState] = useState({
    loading: false,
    error: '',
    rows: [],
  });

  const loadData = useCallback(async (scheduleId, setCode) => {
    try {
      const [analytics, leaderboardRows] = await Promise.all([
        fetchPerformanceAnalytics({
          examScheduleId: scheduleId || null,
          includeUnpublished: false,
        }),
        fetchExamLeaderboard({
          examScheduleId: scheduleId || null,
          quizSetCode: setCode,
        }),
      ]);
      setAnalyticsState({ loading: false, error: '', data: analytics });
      setLeaderboardState({ loading: false, error: '', rows: leaderboardRows });
    } catch (err) {
      const message = err.message || 'Unable to load analytics and leaderboard.';
      setAnalyticsState({ loading: false, error: message, data: null });
      setLeaderboardState({ loading: false, error: message, rows: [] });
    }
  }, []);

  useEffect(() => {
    if (!isApproved) {
      return undefined;
    }

    let cancelled = false;
    fetchAnalyticsExamSchedules()
      .then((rows) => {
        if (cancelled) {
          return;
        }
        setSchedules(rows);
        setSelectedScheduleId(rows[0]?.id || '');
      })
      .catch(() => {
        if (!cancelled) {
          setSchedules([]);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [isApproved]);

  useEffect(() => {
    if (!isApproved) {
      return undefined;
    }

    let cancelled = false;
    Promise.all([
      fetchPerformanceAnalytics({
        examScheduleId: selectedScheduleId || null,
        includeUnpublished: false,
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
          const message = err.message || 'Unable to load analytics.';
          setAnalyticsState({ loading: false, error: message, data: null });
          setLeaderboardState({ loading: false, error: message, rows: [] });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [isApproved, selectedScheduleId, leaderboardSetCode]);

  async function handleRefresh() {
    if (!isApproved) {
      return;
    }
    setAnalyticsState((prev) => ({ ...prev, loading: true, error: '' }));
    setLeaderboardState((prev) => ({ ...prev, loading: true, error: '' }));
    await loadData(selectedScheduleId, leaderboardSetCode);
  }

  return (
    <div className="d-flex flex-column gap-4">
      <PageHeader
        eyebrow="Performance & Leaderboard"
        title="My Analytics &amp; Official Leaderboard"
        description="View your individual score progression, answer accuracy charts, Set A/B/C comparison, and published rankings."
        actions={
          <>
            <button
              type="button"
              className="btn btn-outline-primary fw-semibold"
              onClick={handleRefresh}
              disabled={!isApproved || analyticsState.loading}
            >
              <i className="bi bi-arrow-clockwise me-2" aria-hidden="true" />
              Refresh
            </button>
            <Link to="/student" className="btn btn-primary fw-semibold">
              <i className="bi bi-arrow-left me-2" aria-hidden="true" />
              Back to Student Portal
            </Link>
          </>
        }
      />

      {!isApproved ? (
        <div className="alert alert-warning mb-0" role="alert">
          Performance analytics and official leaderboards become accessible once your student
          account is verified and marked <strong>Approved</strong>.
        </div>
      ) : (
        <>
          {analyticsState.error ? (
            <div className="alert alert-danger mb-0" role="alert">
              {analyticsState.error}
            </div>
          ) : (
            <StudentPerformanceCharts
              individualSummary={analyticsState.data?.individualSummary}
              individualHistory={analyticsState.data?.individualHistory || []}
            />
          )}

          {/* Published Schedule Scope Filter */}
          <section className="surface-card p-3 p-md-4">
            <div className="row g-3 align-items-end">
              <div className="col-md-6">
                <label htmlFor="studentAnalyticsSchedule" className="form-label small fw-semibold mb-1">
                  Select Published Examination for Leaderboard &amp; Set Comparison
                </label>
                <select
                  id="studentAnalyticsSchedule"
                  className="form-select"
                  value={selectedScheduleId}
                  onChange={(e) => setSelectedScheduleId(e.target.value)}
                >
                  <option value="">All Published Examinations</option>
                  {schedules.map((sch) => (
                    <option key={sch.id} value={sch.id}>
                      {sch.title} ({sch.exam_date}) &middot; {sch.published_count} published
                    </option>
                  ))}
                </select>
              </div>
              <div className="col-md-6 small text-secondary">
                Rankings include only results officially marked <strong>Published</strong> by your
                examination committee. Ties are ordered by earliest submission timestamp.
              </div>
            </div>
          </section>

          <LeaderboardSection
            rows={leaderboardState.rows}
            activeSetCode={leaderboardSetCode}
            onSelectSetCode={setLeaderboardSetCode}
            loading={leaderboardState.loading}
            error={leaderboardState.error}
            showExamColumn={!selectedScheduleId}
          />

          {analyticsState.data ? (
            <AnalyticsChartsPanel
              analytics={analyticsState.data}
              scopeLabel="Published Only"
            />
          ) : null}
        </>
      )}
    </div>
  );
}
