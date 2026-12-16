import { useEffect, useState } from 'react';
import { StatusBadge } from '@/components/common/StatusBadge';
import { fetchStudentAuditHistory, fetchStudentExamHistory } from '@/services/adminService';

const STUDENT_STATUS_META = {
  pending_approval: { label: 'Pending Approval', variant: 'warning', icon: 'bi-hourglass-split' },
  approved: { label: 'Approved', variant: 'success', icon: 'bi-check-circle-fill' },
  rejected: { label: 'Rejected', variant: 'danger', icon: 'bi-x-circle-fill' },
  suspended: { label: 'Suspended', variant: 'danger', icon: 'bi-slash-circle-fill' },
};

const ATTEMPT_STATUS_META = {
  not_started: { label: 'Not Started', variant: 'neutral' },
  in_progress: { label: 'In Progress', variant: 'warning' },
  submitted: { label: 'Submitted', variant: 'success' },
  auto_submitted: { label: 'Auto-Submitted', variant: 'info' },
  expired: { label: 'Expired', variant: 'danger' },
};

const RESULT_STATUS_META = {
  not_submitted: { label: 'Not Submitted', variant: 'neutral' },
  submitted: { label: 'Submitted', variant: 'info' },
  awaiting_verification: { label: 'Awaiting Verification', variant: 'warning' },
  approved: { label: 'Approved', variant: 'info' },
  published: { label: 'Published', variant: 'success' },
};

function formatDateTime(value) {
  if (!value) {
    return '—';
  }
  return new Date(value).toLocaleString();
}

/**
 * Staff modal displaying full student registration details, individual examination history, and audit trail.
 */
export function StudentDetailsModal({ student, onClose }) {
  const [state, setState] = useState({
    loading: true,
    error: '',
    logs: [],
    examHistory: [],
  });

  useEffect(() => {
    if (!student?.id) {
      return undefined;
    }

    let cancelled = false;
    Promise.all([fetchStudentAuditHistory(student.id), fetchStudentExamHistory(student.id)])
      .then(([logs, examHistory]) => {
        if (!cancelled) {
          setState({ loading: false, error: '', logs, examHistory });
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setState({
            loading: false,
            error: err.message || 'Unable to load student history details.',
            logs: [],
            examHistory: [],
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [student?.id]);

  const statusMeta = STUDENT_STATUS_META[student.status] || {
    label: student.status,
    variant: 'neutral',
  };

  return (
    <div
      className="modal d-block bg-dark bg-opacity-50"
      tabIndex="-1"
      role="dialog"
      aria-modal="true"
      aria-labelledby="studentDetailModalTitle"
    >
      <div className="modal-dialog modal-xl modal-dialog-centered modal-dialog-scrollable">
        <div className="modal-content">
          <div className="modal-header">
            <div>
              <h2 className="modal-title h5 fw-bold mb-0" id="studentDetailModalTitle">
                Student Profile &amp; Examination History
              </h2>
              <span className="small text-secondary">
                {student.roll_number} &middot; {student.full_name}
              </span>
            </div>
            <button type="button" className="btn-close" aria-label="Close" onClick={onClose} />
          </div>

          <div className="modal-body d-flex flex-column gap-4">
            {state.error ? (
              <div className="alert alert-warning py-2 small mb-0">{state.error}</div>
            ) : null}

            {/* Registration Details */}
            <section>
              <h3 className="h6 fw-bold mb-2">Registration Information</h3>
              <dl className="row small g-2 mb-0 p-3 rounded-3 bg-light-subtle border">
                <dt className="col-sm-3 text-secondary">Roll Number</dt>
                <dd className="col-sm-9 fw-bold text-primary mb-0">{student.roll_number}</dd>

                <dt className="col-sm-3 text-secondary">Full Name</dt>
                <dd className="col-sm-9 fw-semibold mb-0">{student.full_name}</dd>

                <dt className="col-sm-3 text-secondary">Email Address</dt>
                <dd className="col-sm-9 mb-0">{student.email}</dd>

                <dt className="col-sm-3 text-secondary">Account Status</dt>
                <dd className="col-sm-9 mb-0">
                  <StatusBadge
                    label={statusMeta.label}
                    variant={statusMeta.variant}
                    icon={statusMeta.icon}
                  />
                </dd>

                <dt className="col-sm-3 text-secondary">Registration Date</dt>
                <dd className="col-sm-9 mb-0">{formatDateTime(student.created_at)}</dd>

                <dt className="col-sm-3 text-secondary">Last Verified / Updated</dt>
                <dd className="col-sm-9 mb-0">{formatDateTime(student.verified_at)}</dd>

                <dt className="col-sm-3 text-secondary">Status Note / Reason</dt>
                <dd className="col-sm-9 mb-0">{student.status_reason || '—'}</dd>
              </dl>
            </section>

            {/* Individual Examination History */}
            <section>
              <div className="d-flex align-items-center justify-content-between mb-2">
                <h3 className="h6 fw-bold mb-0">Individual Examination History</h3>
                <span className="small text-muted">
                  {state.examHistory.length} assigned attempt record(s)
                </span>
              </div>

              {state.loading ? (
                <p className="text-secondary small mb-0">Loading examination history...</p>
              ) : state.examHistory.length === 0 ? (
                <p className="text-secondary small mb-0 p-3 rounded border bg-light-subtle">
                  No examinations have been assigned to this student yet.
                </p>
              ) : (
                <div className="table-responsive border rounded">
                  <table className="table table-clean mb-0 small">
                    <thead>
                      <tr>
                        <th>Examination</th>
                        <th>Paper</th>
                        <th>Attempt</th>
                        <th>Submitted At</th>
                        <th>Score</th>
                        <th>Result Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {state.examHistory.map((item) => {
                        const attMeta =
                          ATTEMPT_STATUS_META[item.attempt_status] ||
                          ATTEMPT_STATUS_META.not_started;
                        const resMeta =
                          RESULT_STATUS_META[item.result_status] ||
                          RESULT_STATUS_META.not_submitted;

                        return (
                          <tr key={`${item.assignment_id}-${item.attempt_id || 'none'}`}>
                            <td>
                              <div className="fw-semibold text-dark">{item.exam_title}</div>
                              <div className="text-muted">Date: {item.exam_date}</div>
                            </td>
                            <td>
                              <StatusBadge label={item.quiz_set_title} variant="info" />
                            </td>
                            <td>
                              <div className="d-flex flex-column gap-1 align-items-start">
                                {item.attempt_number ? (
                                  <span className="fw-semibold">#{item.attempt_number}</span>
                                ) : null}
                                <StatusBadge label={attMeta.label} variant={attMeta.variant} />
                              </div>
                            </td>
                            <td className="text-secondary">{formatDateTime(item.submitted_at)}</td>
                            <td>
                              {item.marks_obtained !== null && item.marks_obtained !== undefined ? (
                                <div>
                                  <span className="fw-bold text-dark">
                                    {item.marks_obtained} / {item.total_marks}
                                  </span>
                                  <div className="text-muted">{item.percentage}%</div>
                                </div>
                              ) : (
                                <span className="text-muted">—</span>
                              )}
                            </td>
                            <td>
                              <StatusBadge label={resMeta.label} variant={resMeta.variant} />
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            {/* Verification Audit History */}
            <section>
              <h3 className="h6 fw-bold mb-2">Verification Audit History</h3>
              {state.loading ? (
                <p className="text-secondary small mb-0">Loading audit trail...</p>
              ) : state.logs.length === 0 ? (
                <p className="text-secondary small mb-0">
                  No status change actions recorded yet for this student.
                </p>
              ) : (
                <div className="list-group list-group-flush border rounded">
                  {state.logs.map((log) => (
                    <div key={log.id} className="list-group-item small">
                      <div className="d-flex justify-content-between">
                        <strong>
                          {log.old_values?.status || '—'} &rarr; {log.new_values?.status || '—'}
                        </strong>
                        <span className="text-muted">{formatDateTime(log.created_at)}</span>
                      </div>
                      <div className="text-secondary mt-1">
                        By {log.actor_role || 'staff'} &middot; {log.reason || 'No note'}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>

          <div className="modal-footer">
            <button type="button" className="btn btn-secondary" onClick={onClose}>
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
