import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { PageHeader } from '@/components/common/PageHeader';
import { StatusBadge } from '@/components/common/StatusBadge';
import { StudentPerformanceSummary } from '@/components/student/StudentPerformanceSummary';
import { StudentQuizHistorySection } from '@/components/student/StudentQuizHistorySection';
import { PublishedResultDetailModal } from '@/components/student/PublishedResultDetailModal';
import { useAuth } from '@/hooks/useAuth';
import { fetchStudentAssignedExams } from '@/services/assignmentService';
import {
  fetchStudentPublishedResults,
  fetchStudentQuizHistory,
} from '@/services/resultService';

const STATUS_META = {
  pending_approval: {
    label: 'Pending Approval',
    variant: 'warning',
    icon: 'bi-hourglass-split',
    alertClass: 'alert-warning',
    heading: 'Administrator Verification Required',
    message:
      'Your student account is registered and currently Pending Approval. You cannot access examinations until an administrator verifies your college registration.',
  },
  approved: {
    label: 'Approved',
    variant: 'success',
    icon: 'bi-check-circle-fill',
    alertClass: 'alert-success',
    heading: 'Account Verified',
    message:
      'Your student account has been approved by an administrator. Assigned examinations and published results are shown below.',
  },
  rejected: {
    label: 'Rejected',
    variant: 'danger',
    icon: 'bi-x-circle-fill',
    alertClass: 'alert-danger',
    heading: 'Registration Rejected',
    message:
      'Your student registration was rejected by an administrator. Contact your examination department if you believe this is an error.',
  },
  suspended: {
    label: 'Suspended',
    variant: 'danger',
    icon: 'bi-slash-circle-fill',
    alertClass: 'alert-danger',
    heading: 'Account Suspended',
    message:
      'Your student account is currently suspended and cannot access examinations until reactivated by an administrator.',
  },
};

function formatDateTime(value) {
  if (!value) {
    return '—';
  }
  return new Date(value).toLocaleString();
}

function getExamActionState(exam, nowMs) {
  const attemptsUsed = Number(exam.attempts_used || 0);
  const maxAttempts = Number(exam.max_attempts || 1);

  if (exam.latest_attempt_status === 'in_progress') {
    return {
      label: 'In Progress',
      variant: 'warning',
      icon: 'bi-hourglass-top',
      canLaunch: true,
      buttonLabel: 'Resume Examination',
      buttonClass: 'btn-warning',
    };
  }

  if (
    (exam.latest_attempt_status === 'submitted' || exam.latest_attempt_status === 'auto_submitted') &&
    attemptsUsed >= maxAttempts
  ) {
    return {
      label: 'Submitted',
      variant: 'success',
      icon: 'bi-check2-circle',
      canLaunch: false,
      buttonLabel: 'Completed',
      buttonClass: 'btn-outline-secondary',
    };
  }

  const start = new Date(exam.starts_at).getTime();
  const end = new Date(exam.ends_at).getTime();

  if (nowMs < start) {
    return {
      label: 'Upcoming',
      variant: 'info',
      icon: 'bi-clock',
      canLaunch: false,
      buttonLabel: 'Not Started Yet',
      buttonClass: 'btn-outline-secondary',
    };
  }

  if (nowMs >= start && nowMs <= end && attemptsUsed < maxAttempts) {
    return {
      label: 'Open Now',
      variant: 'success',
      icon: 'bi-play-circle',
      canLaunch: true,
      buttonLabel: attemptsUsed > 0 ? 'Start Authorized Re-attempt' : 'Start Examination',
      buttonClass: 'btn-primary',
    };
  }

  return {
    label: 'Window Closed',
    variant: 'neutral',
    icon: 'bi-lock',
    canLaunch: false,
    buttonLabel: 'Closed',
    buttonClass: 'btn-outline-secondary',
  };
}

function isExamCompleted(exam) {
  const attemptsUsed = Number(exam.attempts_used || 0);
  const maxAttempts = Number(exam.max_attempts || 1);
  return (
    (exam.latest_attempt_status === 'submitted' ||
      exam.latest_attempt_status === 'auto_submitted') &&
    attemptsUsed >= maxAttempts
  );
}

function isExamPending(exam, nowMs) {
  if (exam.latest_attempt_status === 'in_progress') {
    return true;
  }
  const attemptsUsed = Number(exam.attempts_used || 0);
  const maxAttempts = Number(exam.max_attempts || 1);
  const endMs = new Date(exam.ends_at).getTime();
  return !isExamCompleted(exam) && attemptsUsed < maxAttempts && nowMs <= endMs;
}

/**
 * Authenticated Student Portal showing verification status, assigned exams, quiz history, and performance summary.
 */
export function StudentDashboardPage() {
  const { user, studentProfile, profileError, refreshProfile } = useAuth();
  const [refreshing, setRefreshing] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [examFilter, setExamFilter] = useState('all'); // 'all' | 'pending' | 'completed'
  const [examsState, setExamsState] = useState({
    loading: false,
    error: '',
    rows: [],
  });
  const [resultsState, setResultsState] = useState({
    loading: false,
    error: '',
    rows: [],
  });
  const [historyState, setHistoryState] = useState({
    loading: false,
    error: '',
    rows: [],
  });
  const [selectedResultRow, setSelectedResultRow] = useState(null);

  const isApproved = studentProfile?.status === 'approved';

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 15000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    if (!isApproved) {
      return undefined;
    }

    let cancelled = false;
    Promise.all([
      fetchStudentAssignedExams(),
      fetchStudentPublishedResults(),
      fetchStudentQuizHistory(),
    ])
      .then(([exams, results, history]) => {
        if (!cancelled) {
          setExamsState({ loading: false, error: '', rows: exams });
          setResultsState({ loading: false, error: '', rows: results });
          setHistoryState({ loading: false, error: '', rows: history });
        }
      })
      .catch((err) => {
        if (!cancelled) {
          const message = err.message || 'Unable to load portal data.';
          setExamsState({ loading: false, error: message, rows: [] });
          setResultsState({ loading: false, error: message, rows: [] });
          setHistoryState({ loading: false, error: message, rows: [] });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [isApproved]);

  async function handleRefreshStatus() {
    setRefreshing(true);
    setNowMs(Date.now());
    try {
      await refreshProfile();
      if (isApproved) {
        const [exams, results, history] = await Promise.all([
          fetchStudentAssignedExams(),
          fetchStudentPublishedResults(),
          fetchStudentQuizHistory(),
        ]);
        setExamsState({ loading: false, error: '', rows: exams });
        setResultsState({ loading: false, error: '', rows: results });
        setHistoryState({ loading: false, error: '', rows: history });
      }
    } finally {
      setRefreshing(false);
    }
  }

  if (!studentProfile) {
    return (
      <section className="surface-card p-4">
        <h1 className="h4 fw-bold mb-2">Student Profile Unavailable</h1>
        <p className="text-secondary mb-3">
          {profileError || 'No matching student profile record was found for this account.'}
        </p>
        <button
          type="button"
          className="btn btn-primary fw-semibold"
          onClick={handleRefreshStatus}
          disabled={refreshing}
        >
          Retry Loading Profile
        </button>
      </section>
    );
  }

  const statusInfo = STATUS_META[studentProfile.status] || STATUS_META.pending_approval;
  const filteredAssignedExams = examsState.rows.filter((exam) => {
    if (examFilter === 'pending') {
      return isExamPending(exam, nowMs);
    }
    if (examFilter === 'completed') {
      return isExamCompleted(exam);
    }
    return true;
  });

  return (
    <div className="d-flex flex-column gap-4">
      <PageHeader
        eyebrow="Student Portal"
        title={`Welcome, ${studentProfile.full_name}`}
        description={`Roll Number: ${studentProfile.roll_number} · Signed in as ${user?.email || studentProfile.email}`}
        actions={
          <>
            <button
              type="button"
              className="btn btn-outline-primary fw-semibold"
              onClick={handleRefreshStatus}
              disabled={refreshing}
            >
              <i className="bi bi-arrow-clockwise me-2" aria-hidden="true" />
              {refreshing ? 'Refreshing...' : 'Refresh Portal'}
            </button>
            {isApproved ? (
              <Link to="/student/analytics" className="btn btn-primary fw-semibold">
                <i className="bi bi-trophy me-2" aria-hidden="true" />
                Leaderboard &amp; Charts
              </Link>
            ) : null}
          </>
        }
      />

      <div className={`alert ${statusInfo.alertClass} d-flex align-items-start gap-3 mb-0`} role="alert">
        <i className={`bi ${statusInfo.icon} fs-4`} aria-hidden="true" />
        <div className="flex-grow-1">
          <div className="d-flex flex-wrap align-items-center justify-content-between gap-2 mb-1">
            <strong>{statusInfo.heading}</strong>
            <StatusBadge
              label={statusInfo.label}
              variant={statusInfo.variant}
              icon={statusInfo.icon}
            />
          </div>
          <p className="mb-0">{statusInfo.message}</p>
          {studentProfile.status_reason ? (
            <p className="mb-0 mt-2 small">
              <strong>Administrator Note:</strong> {studentProfile.status_reason}
            </p>
          ) : null}
        </div>
      </div>

      <section className="surface-card p-4">
        <h2 className="h5 fw-bold mb-3">Registered Student Identification</h2>
        <div className="row g-3 small">
          <div className="col-sm-6 col-lg-3">
            <div className="p-3 rounded-3 bg-light-subtle border h-100">
              <div className="text-secondary mb-1">Roll Number</div>
              <div className="fs-6 fw-bold text-dark">{studentProfile.roll_number}</div>
            </div>
          </div>
          <div className="col-sm-6 col-lg-3">
            <div className="p-3 rounded-3 bg-light-subtle border h-100">
              <div className="text-secondary mb-1">Full Name</div>
              <div className="fs-6 fw-bold text-dark">{studentProfile.full_name}</div>
            </div>
          </div>
          <div className="col-sm-6 col-lg-3">
            <div className="p-3 rounded-3 bg-light-subtle border h-100">
              <div className="text-secondary mb-1">Email Address</div>
              <div className="fw-semibold text-dark text-break">{studentProfile.email}</div>
            </div>
          </div>
          <div className="col-sm-6 col-lg-3">
            <div className="p-3 rounded-3 bg-light-subtle border h-100">
              <div className="text-secondary mb-1">Registered On</div>
              <div className="fw-semibold text-dark">{formatDateTime(studentProfile.created_at)}</div>
            </div>
          </div>
        </div>
      </section>

      {isApproved ? (
        <StudentPerformanceSummary
          exams={examsState.rows}
          publishedResults={resultsState.rows}
          quizHistory={historyState.rows}
          nowMs={nowMs}
        />
      ) : null}

      {/* Assigned Examinations */}
      <section className="surface-card overflow-hidden">
        <div className="p-3 p-md-4 border-bottom bg-light-subtle d-flex flex-wrap align-items-center justify-content-between gap-2">
          <div>
            <h2 className="h5 fw-bold mb-0">My Assigned Examinations</h2>
            <span className="small text-secondary">
              Shows only the examination paper assigned to your account.
            </span>
          </div>
          <div className="d-flex flex-wrap align-items-center gap-2">
            {isApproved ? (
              <div className="btn-group btn-group-sm" role="group" aria-label="Filter examinations">
                <button
                  type="button"
                  className={`btn ${examFilter === 'all' ? 'btn-primary' : 'btn-outline-secondary'}`}
                  onClick={() => setExamFilter('all')}
                >
                  All ({examsState.rows.length})
                </button>
                <button
                  type="button"
                  className={`btn ${examFilter === 'pending' ? 'btn-primary' : 'btn-outline-secondary'}`}
                  onClick={() => setExamFilter('pending')}
                >
                  Pending ({examsState.rows.filter((ex) => isExamPending(ex, nowMs)).length})
                </button>
                <button
                  type="button"
                  className={`btn ${examFilter === 'completed' ? 'btn-primary' : 'btn-outline-secondary'}`}
                  onClick={() => setExamFilter('completed')}
                >
                  Completed ({examsState.rows.filter((ex) => isExamCompleted(ex)).length})
                </button>
              </div>
            ) : null}
            <StatusBadge
              label={isApproved ? `${examsState.rows.length} Assigned` : 'Locked'}
              variant={isApproved ? 'info' : 'neutral'}
              icon={isApproved ? 'bi-journal-check' : 'bi-lock'}
            />
          </div>
        </div>

        {!isApproved ? (
          <div className="p-4 text-secondary">
            Examination access is disabled until your account status is <strong>Approved</strong>.
          </div>
        ) : examsState.error ? (
          <div className="p-4 text-danger">{examsState.error}</div>
        ) : examsState.loading ? (
          <div className="p-4 text-secondary">Loading assigned examinations...</div>
        ) : examsState.rows.length === 0 ? (
          <div className="p-4 text-secondary">
            No available examination has been assigned to you yet. Check back after your
            instructor schedules and assigns your question paper.
          </div>
        ) : (
          <div className="table-responsive">
            <table className="table table-clean mb-0">
              <thead>
                <tr>
                  <th scope="col">Examination</th>
                  <th scope="col">Assigned Paper</th>
                  <th scope="col">Exam Date &amp; Time Window</th>
                  <th scope="col">Duration &amp; Marks</th>
                  <th scope="col">Status</th>
                  <th scope="col" className="text-end">
                    Action
                  </th>
                </tr>
              </thead>
              <tbody>
                {filteredAssignedExams.length === 0 ? (
                  <tr>
                    <td colSpan="6" className="text-center text-secondary py-4">
                      No examinations match this filter.
                    </td>
                  </tr>
                ) : (
                  filteredAssignedExams.map((exam) => {
                    const action = getExamActionState(exam, nowMs);
                    return (
                      <tr key={exam.assignment_id}>
                        <td>
                          <div className="fw-bold text-dark">{exam.exam_title}</div>
                          {exam.exam_description ? (
                            <div className="small text-secondary">{exam.exam_description}</div>
                          ) : null}
                        </td>
                        <td>
                          <StatusBadge label={exam.quiz_set_title} variant="info" />
                        </td>
                        <td className="small text-secondary">
                          <div>
                            <strong>Date:</strong> {exam.exam_date}
                          </div>
                          <div>
                            <strong>Start:</strong> {formatDateTime(exam.starts_at)}
                          </div>
                          <div>
                            <strong>End:</strong> {formatDateTime(exam.ends_at)}
                          </div>
                        </td>
                        <td className="small">
                          <div className="fw-semibold text-dark">
                            {exam.duration_minutes} Minutes
                          </div>
                          <div className="text-secondary">
                            {exam.total_questions} Questions &middot; {exam.total_marks} Marks
                          </div>
                        </td>
                        <td>
                          <StatusBadge
                            label={action.label}
                            variant={action.variant}
                            icon={action.icon}
                          />
                        </td>
                        <td className="text-end">
                          {action.canLaunch ? (
                            <Link
                              to={`/student/exam/${exam.assignment_id}`}
                              className={`btn btn-sm fw-semibold ${action.buttonClass}`}
                            >
                              {action.buttonLabel}
                              <i className="bi bi-arrow-right ms-1" aria-hidden="true" />
                            </Link>
                          ) : (
                            <div>
                              <button
                                type="button"
                                className={`btn btn-sm fw-semibold ${action.buttonClass}`}
                                disabled
                              >
                                {action.buttonLabel}
                              </button>
                              {action.label === 'Window Closed' ? (
                                <div className="small text-muted mt-1">
                                  Ended {formatDateTime(exam.ends_at)}
                                </div>
                              ) : action.label === 'Upcoming' ? (
                                <div className="small text-muted mt-1">
                                  Opens {formatDateTime(exam.starts_at)}
                                </div>
                              ) : null}
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {isApproved ? (
        <StudentQuizHistorySection
          historyRows={historyState.rows}
          loading={historyState.loading}
          error={historyState.error}
        />
      ) : null}

      {/* Published Results (strictly Published only) */}
      <section className="surface-card overflow-hidden">
        <div className="p-3 p-md-4 border-bottom bg-light-subtle d-flex align-items-center justify-content-between">
          <div>
            <h2 className="h5 fw-bold mb-0">Published Results</h2>
            <span className="small text-secondary">
              Marks remain hidden until approved and published by your teacher or administrator.
            </span>
          </div>
          <StatusBadge
            label={`${resultsState.rows.length} Published`}
            variant={resultsState.rows.length > 0 ? 'success' : 'neutral'}
            icon="bi-award"
          />
        </div>

        {!isApproved ? (
          <div className="p-4 text-secondary">
            Verify your account status to view published examination results.
          </div>
        ) : resultsState.error ? (
          <div className="p-4 text-danger">{resultsState.error}</div>
        ) : resultsState.rows.length === 0 ? (
          <div className="p-4 text-secondary">
            No published results available yet. Submitted examinations stay hidden until verified
            and published by your instructor.
          </div>
        ) : (
          <div className="table-responsive">
            <table className="table table-clean mb-0">
              <thead>
                <tr>
                  <th scope="col">Examination</th>
                  <th scope="col">Paper</th>
                  <th scope="col">Breakdown</th>
                  <th scope="col">Score</th>
                  <th scope="col">Published At</th>
                  <th scope="col" className="text-end">
                    Review
                  </th>
                </tr>
              </thead>
              <tbody>
                {resultsState.rows.map((res) => (
                  <tr key={res.exam_result_id}>
                    <td className="fw-bold text-dark">{res.exam_title}</td>
                    <td>
                      <StatusBadge label={res.quiz_set_title} variant="info" />
                    </td>
                    <td className="small">
                      <span className="text-success fw-semibold">{res.correct_count} Correct</span>{' '}
                      &middot;{' '}
                      <span className="text-danger fw-semibold">{res.incorrect_count} Wrong</span>{' '}
                      &middot; <span className="text-muted">{res.unanswered_count} Skipped</span>
                    </td>
                    <td>
                      <div className="fw-bold text-dark">
                        {res.marks_obtained} / {res.total_marks}
                      </div>
                      <div className="small text-success fw-semibold">{res.percentage}%</div>
                    </td>
                    <td className="small text-secondary">{formatDateTime(res.published_at)}</td>
                    <td className="text-end">
                      <button
                        type="button"
                        className="btn btn-sm btn-outline-primary fw-semibold"
                        onClick={() => setSelectedResultRow(res)}
                      >
                        View Answer Key
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {selectedResultRow ? (
        <PublishedResultDetailModal
          resultRow={selectedResultRow}
          onClose={() => setSelectedResultRow(null)}
        />
      ) : null}
    </div>
  );
}
