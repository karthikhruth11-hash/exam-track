import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { PageHeader } from '@/components/common/PageHeader';
import { StatusBadge } from '@/components/common/StatusBadge';
import { AdminLayout } from '@/components/layout/AdminLayout';
import {
  fetchAdminDashboardSnapshot,
  fetchAdminOverview,
  fetchRecentAuditLogs,
} from '@/services/adminService';

/**
 * Administrative Overview showing real-time PostgreSQL KPIs, question bank readiness,
 * examination submission progress, action alerts, and recent audit activity.
 */
export function AdminOverviewPage() {
  const [state, setState] = useState({
    loading: true,
    error: '',
    overview: null,
    snapshot: { quizSets: [], recentExams: [] },
    auditLogs: [],
  });

  const loadData = useCallback(async () => {
    setState((prev) => ({ ...prev, loading: true, error: '' }));
    try {
      const [overview, snapshot, auditLogs] = await Promise.all([
        fetchAdminOverview(),
        fetchAdminDashboardSnapshot(),
        fetchRecentAuditLogs(8),
      ]);
      setState({ loading: false, error: '', overview, snapshot, auditLogs });
    } catch (err) {
      setState({
        loading: false,
        error: err.message || 'Failed to load administrative overview.',
        overview: null,
        snapshot: { quizSets: [], recentExams: [] },
        auditLogs: [],
      });
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      fetchAdminOverview(),
      fetchAdminDashboardSnapshot(),
      fetchRecentAuditLogs(8),
    ])
      .then(([overview, snapshot, auditLogs]) => {
        if (!cancelled) {
          setState({ loading: false, error: '', overview, snapshot, auditLogs });
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setState({
            loading: false,
            error: err.message || 'Failed to load administrative overview.',
            overview: null,
            snapshot: { quizSets: [], recentExams: [] },
            auditLogs: [],
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const ov = state.overview || {};
  const metricCards = [
    {
      label: 'Total Registered Students',
      value: ov.total_students ?? 0,
      icon: 'bi-people-fill',
      linkTo: '/admin/students',
    },
    {
      label: 'Approved Students',
      value: ov.approved_students ?? 0,
      icon: 'bi-person-check-fill',
      linkTo: '/admin/students',
    },
    {
      label: 'Pending Students',
      value: ov.pending_students ?? 0,
      icon: 'bi-hourglass-split',
      linkTo: '/admin/students',
    },
    {
      label: 'Total Examinations',
      value: ov.total_exams ?? 0,
      icon: 'bi-calendar-event',
      linkTo: '/admin/examinations',
    },
    {
      label: 'Ongoing Examinations',
      value: ov.ongoing_exams ?? 0,
      icon: 'bi-broadcast',
      linkTo: '/admin/examinations',
    },
    {
      label: 'Submitted Examinations',
      value: ov.submitted_exams ?? 0,
      icon: 'bi-file-earmark-check',
      linkTo: '/admin/examinations',
    },
    {
      label: 'Pending Results',
      value: ov.pending_results ?? 0,
      icon: 'bi-clipboard-data',
      linkTo: '/admin/results',
    },
    {
      label: 'Published Results',
      value: ov.published_results ?? 0,
      icon: 'bi-award-fill',
      linkTo: '/admin/results',
    },
  ];

  return (
    <AdminLayout>
      <div className="d-flex flex-column gap-4">
        <PageHeader
          eyebrow="Admin Dashboard"
          title="Examination System Overview"
          description="Live PostgreSQL metrics across student verification, question sets, scheduled examinations, and results."
          actions={
            <>
              <button
                type="button"
                className="btn btn-outline-primary fw-semibold"
                onClick={loadData}
                disabled={state.loading}
              >
                <i className="bi bi-arrow-clockwise me-2" aria-hidden="true" />
                Refresh
              </button>
              <Link to="/admin/results" className="btn btn-outline-success fw-semibold">
                <i className="bi bi-award me-2" aria-hidden="true" />
                Review Results
                {ov.pending_results > 0 ? (
                  <span className="badge text-bg-warning ms-2">{ov.pending_results}</span>
                ) : null}
              </Link>
              <Link to="/admin/students" className="btn btn-primary fw-semibold">
                <i className="bi bi-person-check me-2" aria-hidden="true" />
                Verify Students
                {ov.pending_students > 0 ? (
                  <span className="badge text-bg-warning ms-2">{ov.pending_students}</span>
                ) : null}
              </Link>
            </>
          }
        />

        {state.error ? (
          <div className="alert alert-danger mb-0" role="alert">
            {state.error}
          </div>
        ) : null}

        {/* Action Alerts */}
        {!state.loading && (ov.pending_students > 0 || ov.pending_results > 0) ? (
          <div className="row g-3">
            {ov.pending_students > 0 ? (
              <div className="col-md-6">
                <div className="alert alert-warning d-flex align-items-center justify-content-between gap-2 mb-0 h-100">
                  <div className="small">
                    <strong>{ov.pending_students} Student Registration(s)</strong> awaiting account
                    approval before exam access.
                  </div>
                  <Link to="/admin/students" className="btn btn-sm btn-warning fw-semibold text-nowrap">
                    Verify Now
                  </Link>
                </div>
              </div>
            ) : null}
            {ov.pending_results > 0 ? (
              <div className="col-md-6">
                <div className="alert alert-info d-flex align-items-center justify-content-between gap-2 mb-0 h-100">
                  <div className="small">
                    <strong>{ov.pending_results} Evaluated Result(s)</strong> hidden from students
                    until verified &amp; published.
                  </div>
                  <Link to="/admin/results" className="btn btn-sm btn-primary fw-semibold text-nowrap">
                    Inspect &amp; Publish
                  </Link>
                </div>
              </div>
            ) : null}
          </div>
        ) : null}

        {/* 8 Required Overview KPIs */}
        {state.loading && !state.overview ? (
          <div className="surface-card p-5 text-center">
            <div className="spinner-border text-primary mb-2" role="status" aria-hidden="true" />
            <p className="text-secondary mb-0">Loading live PostgreSQL metrics...</p>
          </div>
        ) : (
          <div className="row g-3">
            {metricCards.map((card) => (
              <div className="col-6 col-md-4 col-xl-3" key={card.label}>
                <Link
                  to={card.linkTo}
                  className="surface-card p-3 h-100 d-flex flex-column justify-content-between text-decoration-none"
                >
                  <div className="d-flex align-items-center justify-content-between mb-2">
                    <span className="small text-secondary fw-semibold">{card.label}</span>
                    <i className={`bi ${card.icon} text-primary`} aria-hidden="true" />
                  </div>
                  <div className="h3 fw-bold mb-0 text-dark">{card.value}</div>
                </Link>
              </div>
            ))}
          </div>
        )}

        {/* Question Bank Readiness (Set A, B, C) */}
        <section className="surface-card p-3 p-md-4">
          <div className="d-flex flex-wrap align-items-center justify-content-between gap-2 mb-3">
            <div>
              <h2 className="h5 fw-bold mb-0">Question Paper Bank Readiness</h2>
              <span className="small text-secondary">
                Active multiple-choice questions configured across Set A, Set B, and Set C.
              </span>
            </div>
            <Link to="/admin/questions" className="btn btn-sm btn-outline-primary fw-semibold">
              Manage Question Papers
            </Link>
          </div>

          {state.snapshot.quizSets.length === 0 ? (
            <div className="small text-secondary">No question sets found.</div>
          ) : (
            <div className="row g-3">
              {state.snapshot.quizSets.map((qs) => {
                const target = Math.max(1, Number(qs.target_questions || 20));
                const active = Number(qs.active_questions || 0);
                const pct = Math.min(100, Math.round((active / target) * 100));
                const isReady = active >= target && qs.is_active;

                return (
                  <div className="col-md-4" key={qs.id}>
                    <div className="p-3 rounded-3 border bg-light-subtle h-100">
                      <div className="d-flex align-items-center justify-content-between mb-2">
                        <span className="fw-bold text-dark">{qs.title}</span>
                        <StatusBadge
                          label={qs.is_active ? 'Active' : 'Inactive'}
                          variant={qs.is_active ? 'success' : 'neutral'}
                        />
                      </div>
                      <div className="d-flex justify-content-between small mb-1">
                        <span className="text-secondary">Configured Questions</span>
                        <span className={`fw-bold ${isReady ? 'text-success' : 'text-warning-emphasis'}`}>
                          {active} / {target}
                        </span>
                      </div>
                      <div className="progress" style={{ height: '7px' }}>
                        <div
                          className={`progress-bar ${isReady ? 'bg-success' : 'bg-warning'}`}
                          role="progressbar"
                          style={{ width: `${pct}%` }}
                          aria-valuenow={pct}
                          aria-valuemin="0"
                          aria-valuemax="100"
                        />
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Recent Examinations Snapshot */}
        <section className="surface-card overflow-hidden">
          <div className="p-3 p-md-4 border-bottom bg-light-subtle d-flex flex-wrap align-items-center justify-content-between gap-2">
            <div>
              <h2 className="h5 fw-bold mb-0">Recent Examinations &amp; Result Progress</h2>
              <span className="small text-secondary">
                Live assignment, submission, and publication counts per scheduled examination.
              </span>
            </div>
            <Link to="/admin/examinations" className="btn btn-sm btn-outline-primary fw-semibold">
              Open Exam Console
            </Link>
          </div>

          {state.snapshot.recentExams.length === 0 ? (
            <div className="p-4 text-secondary small">
              No examination schedules created yet. Create a schedule in Examination Management to
              monitor live progress.
            </div>
          ) : (
            <div className="table-responsive">
              <table className="table table-clean mb-0 small">
                <thead>
                  <tr>
                    <th>Examination</th>
                    <th>Availability</th>
                    <th>Assigned</th>
                    <th>In Progress</th>
                    <th>Submitted</th>
                    <th>Pending Results</th>
                    <th>Published</th>
                    <th className="text-end">Quick Links</th>
                  </tr>
                </thead>
                <tbody>
                  {state.snapshot.recentExams.map((ex) => (
                    <tr key={ex.id}>
                      <td>
                        <div className="fw-bold text-dark">{ex.title}</div>
                        <div className="text-muted">
                          {ex.exam_date} &middot; {ex.duration_minutes} mins
                        </div>
                      </td>
                      <td>
                        <StatusBadge
                          label={ex.is_available ? 'Visible' : 'Hidden'}
                          variant={ex.is_available ? 'success' : 'neutral'}
                        />
                      </td>
                      <td className="fw-semibold">{ex.assigned_count}</td>
                      <td className="text-warning-emphasis fw-semibold">{ex.in_progress_count}</td>
                      <td className="text-primary fw-semibold">{ex.submitted_count}</td>
                      <td className="text-secondary fw-semibold">{ex.pending_results_count}</td>
                      <td className="text-success fw-bold">{ex.published_results_count}</td>
                      <td className="text-end">
                        <div className="d-inline-flex gap-1">
                          <Link to="/admin/assignments" className="btn btn-sm btn-outline-secondary">
                            Assign
                          </Link>
                          <Link to="/admin/results" className="btn btn-sm btn-outline-success">
                            Results
                          </Link>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* Recent Audit Log Activity */}
        <section className="surface-card overflow-hidden">
          <div className="p-3 p-md-4 border-bottom bg-light-subtle d-flex align-items-center justify-content-between">
            <h2 className="h5 fw-bold mb-0">Recent Audit Log Activity</h2>
            <StatusBadge label="Audited Trail" variant="info" icon="bi-journal-lock" />
          </div>
          {state.auditLogs.length === 0 ? (
            <div className="p-4 text-secondary small">
              No administrative audit events recorded yet. Approving students, assigning papers,
              or publishing results automatically writes an immutable record here.
            </div>
          ) : (
            <div className="table-responsive">
              <table className="table table-clean mb-0 small">
                <thead>
                  <tr>
                    <th scope="col">Action</th>
                    <th scope="col">Target</th>
                    <th scope="col">Role</th>
                    <th scope="col">Details / Reason</th>
                    <th scope="col" className="text-end">
                      Timestamp
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {state.auditLogs.map((log) => (
                    <tr key={log.id}>
                      <td className="fw-semibold text-dark">{log.action}</td>
                      <td className="text-secondary">{log.target_table || '—'}</td>
                      <td>
                        <StatusBadge label={log.actor_role || 'system'} variant="neutral" />
                      </td>
                      <td className="text-secondary">{log.reason || '—'}</td>
                      <td className="text-end text-muted">
                        {new Date(log.created_at).toLocaleString()}
                      </td>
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
