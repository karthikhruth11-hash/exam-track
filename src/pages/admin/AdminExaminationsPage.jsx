import { useCallback, useEffect, useMemo, useState } from 'react';
import { ExamScheduleModal } from '@/components/admin/assignments/ExamScheduleModal';
import { OverrideAssignmentModal } from '@/components/admin/assignments/OverrideAssignmentModal';
import { ExamSecurityMonitorPanel } from '@/components/admin/security/ExamSecurityMonitorPanel';
import { PageHeader } from '@/components/common/PageHeader';
import { StatusBadge } from '@/components/common/StatusBadge';
import { AdminLayout } from '@/components/layout/AdminLayout';
import { useAuth } from '@/hooks/useAuth';
import {
  authorizeExtraAttempt,
  closeExpiredAttempts,
  createExamSchedule,
  fetchExamMonitor,
  fetchExamSchedules,
  toggleExamAvailability,
  updateExamSchedule,
} from '@/services/assignmentService';
import { fetchQuizSetsWithCounts } from '@/services/questionService';

const ATTEMPT_BADGE_MAP = {
  not_started: { label: 'Not Started', variant: 'neutral', icon: 'bi-dash-circle' },
  in_progress: { label: 'In Progress', variant: 'warning', icon: 'bi-hourglass-split' },
  submitted: { label: 'Submitted', variant: 'success', icon: 'bi-check-circle-fill' },
  auto_submitted: { label: 'Auto-Submitted', variant: 'info', icon: 'bi-alarm-fill' },
  expired: { label: 'Expired', variant: 'danger', icon: 'bi-x-circle' },
};

function formatDateTime(value) {
  if (!value) {
    return '—';
  }
  return new Date(value).toLocaleString();
}

/**
 * Admin Examination Management console for scheduling exams, editing durations/windows,
 * monitoring live submissions, sweeping expired timers, and authorizing re-attempts.
 */
export function AdminExaminationsPage() {
  const { role } = useAuth();
  const isAdmin = role === 'super_admin' || role === 'admin';

  const [schedulesState, setSchedulesState] = useState({
    loading: true,
    error: '',
    rows: [],
  });
  const [quizSets, setQuizSets] = useState([]);
  const [selectedScheduleId, setSelectedScheduleId] = useState('');
  const [monitorState, setMonitorState] = useState({
    loading: false,
    error: '',
    rows: [],
  });

  const [scheduleModal, setScheduleModal] = useState({ open: false, schedule: null });
  const [reattemptTarget, setReattemptTarget] = useState(null);
  const [feedback, setFeedback] = useState({ type: '', message: '' });

  const loadMonitor = useCallback(async (scheduleId) => {
    if (!scheduleId) {
      setMonitorState({ loading: false, error: '', rows: [] });
      return;
    }
    setMonitorState((prev) => ({ ...prev, loading: true, error: '' }));
    try {
      const rows = await fetchExamMonitor(scheduleId);
      setMonitorState({ loading: false, error: '', rows });
    } catch (err) {
      setMonitorState({
        loading: false,
        error: err.message || 'Unable to load submission monitor.',
        rows: [],
      });
    }
  }, []);

  const loadSchedules = useCallback(async (preferId = '') => {
    setSchedulesState((prev) => ({ ...prev, loading: true, error: '' }));
    try {
      const [schedules, sets] = await Promise.all([
        fetchExamSchedules(),
        fetchQuizSetsWithCounts(),
      ]);
      setSchedulesState({ loading: false, error: '', rows: schedules });
      setQuizSets(sets);
      setSelectedScheduleId((current) => {
        const candidate = preferId || current;
        if (candidate && schedules.some((s) => s.id === candidate)) {
          return candidate;
        }
        return schedules[0]?.id || '';
      });
    } catch (err) {
      setSchedulesState({
        loading: false,
        error: err.message || 'Unable to load examination schedules.',
        rows: [],
      });
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    Promise.all([fetchExamSchedules(), fetchQuizSetsWithCounts()])
      .then(([schedules, sets]) => {
        if (cancelled) {
          return;
        }
        setSchedulesState({ loading: false, error: '', rows: schedules });
        setQuizSets(sets);
        if (schedules[0]?.id) {
          setSelectedScheduleId(schedules[0].id);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setSchedulesState({
            loading: false,
            error: err.message || 'Unable to load examination schedules.',
            rows: [],
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!selectedScheduleId) {
      return undefined;
    }
    let cancelled = false;
    fetchExamMonitor(selectedScheduleId)
      .then((rows) => {
        if (!cancelled) {
          setMonitorState({ loading: false, error: '', rows });
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setMonitorState({
            loading: false,
            error: err.message || 'Unable to load submission monitor.',
            rows: [],
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [selectedScheduleId]);

  const selectedSchedule =
    schedulesState.rows.find((s) => s.id === selectedScheduleId) || null;

  const monitorStats = useMemo(() => {
    const rows = monitorState.rows;
    return {
      assigned: rows.length,
      notStarted: rows.filter((r) => r.attempt_status === 'not_started').length,
      inProgress: rows.filter((r) => r.attempt_status === 'in_progress').length,
      submitted: rows.filter(
        (r) => r.attempt_status === 'submitted' || r.attempt_status === 'auto_submitted',
      ).length,
    };
  }, [monitorState.rows]);

  async function handleSaveSchedule(payload) {
    if (payload.examScheduleId) {
      const updated = await updateExamSchedule(payload);
      setScheduleModal({ open: false, schedule: null });
      setFeedback({ type: 'success', message: `Updated examination "${updated.title}".` });
      await Promise.all([loadSchedules(updated.id), loadMonitor(updated.id)]);
    } else {
      const created = await createExamSchedule(payload);
      setScheduleModal({ open: false, schedule: null });
      setFeedback({ type: 'success', message: `Scheduled examination "${created.title}".` });
      await Promise.all([loadSchedules(created.id), loadMonitor(created.id)]);
    }
  }

  async function handleToggleAvailability(schedule) {
    setFeedback({ type: '', message: '' });
    try {
      const updated = await toggleExamAvailability(schedule.id, !schedule.is_available);
      setFeedback({
        type: 'success',
        message: `"${updated.title}" is now ${
          updated.is_available ? 'Visible to Assigned Students' : 'Hidden'
        }.`,
      });
      await loadSchedules(updated.id);
    } catch (err) {
      setFeedback({ type: 'danger', message: err.message || 'Unable to toggle availability.' });
    }
  }

  async function handleSweepExpired() {
    if (!selectedSchedule) {
      return;
    }
    setFeedback({ type: '', message: '' });
    try {
      const count = await closeExpiredAttempts(selectedSchedule.id);
      setFeedback({
        type: 'success',
        message:
          count > 0
            ? `Auto-submitted ${count} expired examination attempt(s).`
            : 'No expired in-progress attempts found.',
      });
      await loadMonitor(selectedSchedule.id);
    } catch (err) {
      setFeedback({ type: 'danger', message: err.message || 'Unable to sweep expired attempts.' });
    }
  }

  return (
    <AdminLayout>
      <div className="d-flex flex-column gap-4">
        <PageHeader
          eyebrow="Examination Management"
          title="Schedules, Timers &amp; Live Submissions"
          description="Schedule examinations, configure duration and availability, monitor student progress, and authorize audited re-attempts."
          actions={
            <button
              type="button"
              className="btn btn-primary fw-semibold"
              onClick={() => setScheduleModal({ open: true, schedule: null })}
            >
              <i className="bi bi-calendar-plus me-2" aria-hidden="true" />
              Schedule Examination
            </button>
          }
        />

        {feedback.message ? (
          <div
            className={`alert ${
              feedback.type === 'success' ? 'alert-success' : 'alert-danger'
            } alert-dismissible fade show mb-0`}
            role="alert"
          >
            {feedback.message}
            <button
              type="button"
              className="btn-close"
              aria-label="Close alert"
              onClick={() => setFeedback({ type: '', message: '' })}
            />
          </div>
        ) : null}

        {schedulesState.error ? (
          <div className="alert alert-danger mb-0" role="alert">
            {schedulesState.error}
          </div>
        ) : null}

        {/* Schedules Table */}
        <section className="surface-card overflow-hidden">
          <div className="p-3 border-bottom bg-light-subtle d-flex align-items-center justify-content-between">
            <h2 className="h6 fw-bold mb-0">Configured Examination Schedules</h2>
            <span className="small text-muted">{schedulesState.rows.length} total</span>
          </div>

          {schedulesState.loading ? (
            <div className="p-4 text-center text-secondary">Loading examination schedules...</div>
          ) : schedulesState.rows.length === 0 ? (
            <div className="p-4 text-secondary">
              No examination schedules created yet. Click <strong>Schedule Examination</strong> to
              create one.
            </div>
          ) : (
            <div className="table-responsive">
              <table className="table table-clean mb-0">
                <thead>
                  <tr>
                    <th>Examination</th>
                    <th>Schedule Window</th>
                    <th>Duration &amp; Marks</th>
                    <th>Assigned</th>
                    <th>Visibility</th>
                    <th className="text-end">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {schedulesState.rows.map((sch) => {
                    const isSelected = sch.id === selectedScheduleId;
                    return (
                      <tr key={sch.id} className={isSelected ? 'table-primary' : ''}>
                        <td>
                          <div className="fw-bold text-dark">{sch.title}</div>
                          {sch.default_quiz_set_title ? (
                            <span className="small text-muted">
                              Default: {sch.default_quiz_set_title}
                            </span>
                          ) : null}
                        </td>
                        <td className="small text-secondary">
                          <div>Start: {formatDateTime(sch.starts_at)}</div>
                          <div>End: {formatDateTime(sch.ends_at)}</div>
                        </td>
                        <td className="small">
                          <div className="fw-semibold">{sch.duration_minutes} mins</div>
                          <div className="text-muted">
                            {sch.total_questions} Qs &middot; {sch.total_marks} Marks
                          </div>
                        </td>
                        <td className="fw-semibold">{sch.assigned_count}</td>
                        <td>
                          <StatusBadge
                            label={sch.is_available ? 'Visible' : 'Draft'}
                            variant={sch.is_available ? 'success' : 'neutral'}
                          />
                        </td>
                        <td className="text-end">
                          <div className="d-inline-flex flex-wrap gap-1">
                            <button
                              type="button"
                              className={`btn btn-sm ${
                                isSelected ? 'btn-primary' : 'btn-outline-primary'
                              }`}
                              onClick={() => setSelectedScheduleId(sch.id)}
                            >
                              Monitor
                            </button>
                            <button
                              type="button"
                              className="btn btn-sm btn-outline-secondary"
                              onClick={() => setScheduleModal({ open: true, schedule: sch })}
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              className={`btn btn-sm ${
                                sch.is_available ? 'btn-outline-warning text-dark' : 'btn-outline-success'
                              }`}
                              onClick={() => handleToggleAvailability(sch)}
                            >
                              {sch.is_available ? 'Hide' : 'Publish'}
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* Live Submission Monitor */}
        {selectedSchedule ? (
          <>
            <div className="row g-3">
              <div className="col-6 col-md-3">
                <div className="surface-card p-3">
                  <div className="small text-secondary">Assigned Students</div>
                  <div className="h4 fw-bold mb-0">{monitorStats.assigned}</div>
                </div>
              </div>
              <div className="col-6 col-md-3">
                <div className="surface-card p-3">
                  <div className="small text-secondary">Not Started</div>
                  <div className="h4 fw-bold text-secondary mb-0">{monitorStats.notStarted}</div>
                </div>
              </div>
              <div className="col-6 col-md-3">
                <div className="surface-card p-3">
                  <div className="small text-secondary">Ongoing Attempts</div>
                  <div className="h4 fw-bold text-warning-emphasis mb-0">
                    {monitorStats.inProgress}
                  </div>
                </div>
              </div>
              <div className="col-6 col-md-3">
                <div className="surface-card p-3">
                  <div className="small text-secondary">Submitted / Auto-Submitted</div>
                  <div className="h4 fw-bold text-success mb-0">{monitorStats.submitted}</div>
                </div>
              </div>
            </div>

            <section className="surface-card overflow-hidden">
              <div className="p-3 p-md-4 border-bottom bg-light-subtle d-flex flex-column flex-md-row align-items-md-center justify-content-between gap-2">
                <div>
                  <h2 className="h5 fw-bold mb-0">
                    Submission Monitor — {selectedSchedule.title}
                  </h2>
                  <span className="small text-secondary">
                    Tracks active timers, last autosave timestamps, and completed submissions.
                  </span>
                </div>
                <div className="d-flex flex-wrap gap-2">
                  <button
                    type="button"
                    className="btn btn-sm btn-outline-warning text-dark fw-semibold"
                    onClick={handleSweepExpired}
                  >
                    <i className="bi bi-alarm me-1" aria-hidden="true" />
                    Sweep Expired Timers
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-outline-primary fw-semibold"
                    onClick={() => loadMonitor(selectedSchedule.id)}
                    disabled={monitorState.loading}
                  >
                    <i className="bi bi-arrow-clockwise me-1" aria-hidden="true" />
                    Refresh Monitor
                  </button>
                </div>
              </div>

              {monitorState.error ? (
                <div className="p-4 text-danger">{monitorState.error}</div>
              ) : monitorState.loading ? (
                <div className="p-5 text-center text-secondary">Loading live monitor...</div>
              ) : monitorState.rows.length === 0 ? (
                <div className="p-5 text-center text-secondary">
                  No students are assigned to this examination yet. Assign papers in the{' '}
                  <strong>Assignments</strong> tab.
                </div>
              ) : (
                <div className="table-responsive">
                  <table className="table table-clean mb-0 small">
                    <thead>
                      <tr>
                        <th>Roll No.</th>
                        <th>Student</th>
                        <th>Paper</th>
                        <th>Attempt Status</th>
                        <th>Progress</th>
                        <th>Server Timestamps</th>
                        <th>Attempts</th>
                        {isAdmin ? <th className="text-end">Admin Control</th> : null}
                      </tr>
                    </thead>
                    <tbody>
                      {monitorState.rows.map((row) => {
                        const badge =
                          ATTEMPT_BADGE_MAP[row.attempt_status] || ATTEMPT_BADGE_MAP.not_started;
                        const canGrantExtra =
                          isAdmin &&
                          row.attempt_status !== 'in_progress' &&
                          Number(row.attempts_used) >= Number(row.max_attempts);

                        return (
                          <tr key={row.assignment_id}>
                            <td className="fw-bold text-primary">{row.roll_number}</td>
                            <td className="fw-semibold text-dark">{row.full_name}</td>
                            <td>
                              <StatusBadge label={row.quiz_set_title} variant="info" />
                            </td>
                            <td>
                              <StatusBadge
                                label={badge.label}
                                variant={badge.variant}
                                icon={badge.icon}
                              />
                            </td>
                            <td>
                              {row.latest_attempt_id ? (
                                <span className="fw-semibold">
                                  {row.answered_count} / {row.total_questions}
                                </span>
                              ) : (
                                '—'
                              )}
                            </td>
                            <td className="text-secondary">
                              {row.started_at ? (
                                <>
                                  <div>Started: {formatDateTime(row.started_at)}</div>
                                  <div>
                                    {row.submitted_at
                                      ? `Submitted: ${formatDateTime(row.submitted_at)}`
                                      : `Deadline: ${formatDateTime(row.deadline_at)}`}
                                  </div>
                                </>
                              ) : (
                                'Not started'
                              )}
                            </td>
                            <td className="fw-semibold">
                              {row.attempts_used} / {row.max_attempts}
                            </td>
                            {isAdmin ? (
                              <td className="text-end">
                                {canGrantExtra ? (
                                  <button
                                    type="button"
                                    className="btn btn-sm btn-outline-warning text-dark"
                                    onClick={() => setReattemptTarget(row)}
                                  >
                                    Authorize Re-attempt
                                  </button>
                                ) : (
                                  <span className="text-muted">—</span>
                                )}
                              </td>
                            ) : null}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            {/* Additive Real-Time Exam Security Panel for Selected Examination */}
            <ExamSecurityMonitorPanel
              schedules={schedulesState.rows}
              defaultScheduleId={selectedSchedule.id}
              showScheduleFilter={false}
            />
          </>
        ) : null}

        {scheduleModal.open ? (
          <ExamScheduleModal
            quizSets={quizSets}
            initialSchedule={scheduleModal.schedule}
            onClose={() => setScheduleModal({ open: false, schedule: null })}
            onSave={handleSaveSchedule}
          />
        ) : null}

        {reattemptTarget ? (
          <OverrideAssignmentModal
            title={`Authorize Extra Attempt — ${reattemptTarget.roll_number}`}
            description={`Allow ${reattemptTarget.full_name} (${reattemptTarget.roll_number}) one additional attempt for "${selectedSchedule?.title}". This action is recorded in the audit log.`}
            onClose={() => setReattemptTarget(null)}
            onConfirm={async (reason) => {
              await authorizeExtraAttempt({
                assignmentId: reattemptTarget.assignment_id,
                reason,
              });
              setReattemptTarget(null);
              setFeedback({
                type: 'success',
                message: `Authorized an extra attempt for ${reattemptTarget.full_name}.`,
              });
              await loadMonitor(selectedSchedule.id);
            }}
          />
        ) : null}
      </div>
    </AdminLayout>
  );
}
