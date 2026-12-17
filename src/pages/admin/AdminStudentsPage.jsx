import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { StudentDetailsModal } from '@/components/admin/students/StudentDetailsModal';
import { PageHeader } from '@/components/common/PageHeader';
import { StatusBadge } from '@/components/common/StatusBadge';
import { AdminLayout } from '@/components/layout/AdminLayout';
import { useAuth } from '@/hooks/useAuth';
import { fetchStudents, updateStudentVerificationStatus } from '@/services/adminService';

const STATUS_BADGE_MAP = {
  pending_approval: { label: 'Pending Approval', variant: 'warning', icon: 'bi-hourglass-split' },
  approved: { label: 'Approved', variant: 'success', icon: 'bi-check-circle-fill' },
  rejected: { label: 'Rejected', variant: 'danger', icon: 'bi-x-circle-fill' },
  suspended: { label: 'Suspended', variant: 'danger', icon: 'bi-slash-circle-fill' },
};

const ACTION_CONFIG = {
  approved: {
    title: 'Approve Student Registration',
    buttonLabel: 'Confirm Approval',
    buttonClass: 'btn-success',
    requireReason: false,
    placeholder: 'Optional verification note (e.g., College ID verified)',
  },
  reactivated: {
    targetStatus: 'approved',
    title: 'Reactivate Student Account',
    buttonLabel: 'Confirm Reactivation',
    buttonClass: 'btn-success',
    requireReason: false,
    placeholder: 'Optional note for reactivating this student account',
  },
  rejected: {
    title: 'Reject Student Registration',
    buttonLabel: 'Confirm Rejection',
    buttonClass: 'btn-danger',
    requireReason: true,
    placeholder: 'Required reason (e.g., Roll number not found in department register)',
  },
  suspended: {
    title: 'Suspend Student Account',
    buttonLabel: 'Confirm Suspension',
    buttonClass: 'btn-warning',
    requireReason: true,
    placeholder: 'Required reason for suspending account access',
  },
};

function formatDateTime(value) {
  if (!value) {
    return '—';
  }
  return new Date(value).toLocaleString();
}

/**
 * Admin Student Management module for viewing, searching, approving, rejecting, suspending, and reactivating students.
 */
export function AdminStudentsPage() {
  const { role } = useAuth();
  const canManageAccounts = role === 'super_admin' || role === 'admin';
  const [searchTerm, setSearchTerm] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [studentsState, setStudentsState] = useState({
    loading: true,
    error: '',
    rows: [],
  });
  const [feedback, setFeedback] = useState({ type: '', message: '' });

  // Student Details & Exam History Modal state
  const [selectedStudent, setSelectedStudent] = useState(null);

  // Confirmation Action Modal state
  const [actionModal, setActionModal] = useState({
    open: false,
    student: null,
    actionKey: '',
    reason: '',
    error: '',
    submitting: false,
  });

  const loadStudents = useCallback(async (searchValue, filterValue) => {
    setStudentsState((prev) => ({ ...prev, loading: true, error: '' }));
    try {
      const rows = await fetchStudents({
        search: searchValue,
        statusFilter: filterValue,
      });
      setStudentsState({ loading: false, error: '', rows });
    } catch (err) {
      setStudentsState({
        loading: false,
        error: err.message || 'Failed to load students.',
        rows: [],
      });
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetchStudents({ search: appliedSearch, statusFilter })
      .then((rows) => {
        if (!cancelled) {
          setStudentsState({ loading: false, error: '', rows });
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setStudentsState({
            loading: false,
            error: err.message || 'Failed to load students.',
            rows: [],
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [appliedSearch, statusFilter]);

  function handleSearchSubmit(event) {
    event.preventDefault();
    setAppliedSearch(searchTerm);
  }

  function handleClearFilters() {
    setSearchTerm('');
    setAppliedSearch('');
    setStatusFilter('all');
  }

  function openDetailModal(student) {
    setSelectedStudent(student);
  }

  function openActionModal(student, actionKey) {
    setActionModal({
      open: true,
      student,
      actionKey,
      reason: '',
      error: '',
      submitting: false,
    });
  }

  function closeActionModal() {
    if (actionModal.submitting) {
      return;
    }
    setActionModal({
      open: false,
      student: null,
      actionKey: '',
      reason: '',
      error: '',
      submitting: false,
    });
  }

  async function handleConfirmStatusChange(event) {
    event.preventDefault();
    const cfg = ACTION_CONFIG[actionModal.actionKey];
    if (!cfg || !actionModal.student) {
      return;
    }

    const trimmedReason = actionModal.reason.trim();
    if (cfg.requireReason && !trimmedReason) {
      setActionModal((prev) => ({
        ...prev,
        error: 'Please enter a reason before confirming this action.',
      }));
      return;
    }

    const targetStatus = cfg.targetStatus || actionModal.actionKey;

    setActionModal((prev) => ({ ...prev, submitting: true, error: '' }));
    try {
      const updated = await updateStudentVerificationStatus({
        studentId: actionModal.student.id,
        newStatus: targetStatus,
        reason: trimmedReason,
      });

      setActionModal({
        open: false,
        student: null,
        actionKey: '',
        reason: '',
        error: '',
        submitting: false,
      });
      setFeedback({
        type: 'success',
        message: `Updated ${updated.full_name} (${updated.roll_number}) to ${
          STATUS_BADGE_MAP[updated.status]?.label || updated.status
        }.`,
      });
      await loadStudents(appliedSearch, statusFilter);
    } catch (err) {
      setActionModal((prev) => ({
        ...prev,
        submitting: false,
        error: err.message || 'Unable to update student account status.',
      }));
    }
  }

  const activeConfig = ACTION_CONFIG[actionModal.actionKey] || null;

  return (
    <AdminLayout>
      <div className="d-flex flex-column gap-4">
        <PageHeader
          eyebrow="Student Verification"
          title="Registered Students Directory"
          description="Search students by name or roll number, review registration details, and approve, reject, suspend, or reactivate accounts."
          actions={
            <div className="d-flex flex-wrap gap-2">
              {canManageAccounts ? (
                <Link to="/admin/users" className="btn btn-primary fw-semibold">
                  <i className="bi bi-person-gear me-2" aria-hidden="true" />
                  User Lifecycle Console
                </Link>
              ) : null}
              <button
                type="button"
                className="btn btn-outline-primary fw-semibold"
                onClick={() => loadStudents(appliedSearch, statusFilter)}
                disabled={studentsState.loading}
              >
                <i className="bi bi-arrow-clockwise me-2" aria-hidden="true" />
                Refresh List
              </button>
            </div>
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

        <section className="surface-card p-3 p-md-4">
          <form onSubmit={handleSearchSubmit} className="row g-2 align-items-end">
            <div className="col-12 col-md-5">
              <label htmlFor="studentSearchInput" className="form-label small fw-semibold mb-1">
                Search by Name or Roll Number
              </label>
              <div className="input-group">
                <span className="input-group-text bg-white">
                  <i className="bi bi-search text-secondary" aria-hidden="true" />
                </span>
                <input
                  id="studentSearchInput"
                  type="text"
                  className="form-control"
                  placeholder="e.g., 101 or Asha"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                />
              </div>
            </div>

            <div className="col-12 col-sm-6 col-md-4">
              <label htmlFor="studentStatusFilter" className="form-label small fw-semibold mb-1">
                Account Status
              </label>
              <select
                id="studentStatusFilter"
                className="form-select"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
              >
                <option value="all">All Statuses</option>
                <option value="pending_approval">Pending Approval</option>
                <option value="approved">Approved</option>
                <option value="rejected">Rejected</option>
                <option value="suspended">Suspended</option>
              </select>
            </div>

            <div className="col-12 col-sm-6 col-md-3 d-flex gap-2">
              <button type="submit" className="btn btn-primary fw-semibold flex-grow-1">
                Search
              </button>
              <button
                type="button"
                className="btn btn-outline-secondary"
                onClick={handleClearFilters}
              >
                Reset
              </button>
            </div>
          </form>
        </section>

        <section className="surface-card overflow-hidden">
          <div className="p-3 border-bottom bg-light-subtle d-flex align-items-center justify-content-between">
            <span className="fw-semibold text-dark">
              Showing {studentsState.rows.length}{' '}
              {studentsState.rows.length === 1 ? 'student' : 'students'}
            </span>
            <span className="small text-muted">Sorted by newest registration</span>
          </div>

          {studentsState.error ? (
            <div className="p-4 text-danger">{studentsState.error}</div>
          ) : studentsState.loading ? (
            <div className="p-5 text-center">
              <div className="spinner-border text-primary mb-2" role="status" aria-hidden="true" />
              <p className="text-secondary mb-0">Loading registered students...</p>
            </div>
          ) : studentsState.rows.length === 0 ? (
            <div className="p-5 text-center text-secondary">
              <i className="bi bi-inbox fs-2 d-block mb-2" aria-hidden="true" />
              No registered students match the current filter.
            </div>
          ) : (
            <div className="table-responsive">
              <table className="table table-clean mb-0">
                <thead>
                  <tr>
                    <th scope="col">Roll No.</th>
                    <th scope="col">Student Name</th>
                    <th scope="col">Email Address</th>
                    <th scope="col">Registered On</th>
                    <th scope="col">Status</th>
                    <th scope="col" className="text-end">
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {studentsState.rows.map((student) => {
                    const badge =
                      STATUS_BADGE_MAP[student.status] || STATUS_BADGE_MAP.pending_approval;

                    return (
                      <tr key={student.id}>
                        <td className="fw-bold text-primary">{student.roll_number}</td>
                        <td className="fw-semibold text-dark">{student.full_name}</td>
                        <td className="text-secondary small">{student.email}</td>
                        <td className="text-secondary small">
                          {formatDateTime(student.created_at)}
                        </td>
                        <td>
                          <StatusBadge
                            label={badge.label}
                            variant={badge.variant}
                            icon={badge.icon}
                          />
                        </td>
                        <td className="text-end">
                          <div className="d-inline-flex flex-wrap justify-content-end gap-1">
                            <button
                              type="button"
                              className="btn btn-sm btn-outline-secondary"
                              onClick={() => openDetailModal(student)}
                            >
                              Details
                            </button>

                            {canManageAccounts && student.status === 'pending_approval' ? (
                              <>
                                <button
                                  type="button"
                                  className="btn btn-sm btn-success"
                                  onClick={() => openActionModal(student, 'approved')}
                                >
                                  Approve
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-sm btn-outline-danger"
                                  onClick={() => openActionModal(student, 'rejected')}
                                >
                                  Reject
                                </button>
                              </>
                            ) : null}

                            {canManageAccounts && student.status === 'approved' ? (
                              <button
                                type="button"
                                className="btn btn-sm btn-outline-warning text-dark"
                                onClick={() => openActionModal(student, 'suspended')}
                              >
                                Suspend
                              </button>
                            ) : null}

                            {canManageAccounts && student.status === 'rejected' ? (
                              <button
                                type="button"
                                className="btn btn-sm btn-outline-success"
                                onClick={() => openActionModal(student, 'approved')}
                              >
                                Approve
                              </button>
                            ) : null}

                            {canManageAccounts && student.status === 'suspended' ? (
                              <button
                                type="button"
                                className="btn btn-sm btn-success"
                                onClick={() => openActionModal(student, 'reactivated')}
                              >
                                Reactivate
                              </button>
                            ) : null}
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

        {/* Student Details, Exam History & Audit History Modal */}
        {selectedStudent ? (
          <StudentDetailsModal
            student={selectedStudent}
            onClose={() => setSelectedStudent(null)}
          />
        ) : null}

        {/* Status Confirmation Modal */}
        {actionModal.open && activeConfig && actionModal.student ? (
          <div
            className="modal d-block bg-dark bg-opacity-50"
            tabIndex="-1"
            role="dialog"
            aria-modal="true"
            aria-labelledby="statusActionModalTitle"
          >
            <div className="modal-dialog modal-dialog-centered">
              <div className="modal-content">
                <form onSubmit={handleConfirmStatusChange}>
                  <div className="modal-header">
                    <h2 className="modal-title h5 fw-bold" id="statusActionModalTitle">
                      {activeConfig.title}
                    </h2>
                    <button
                      type="button"
                      className="btn-close"
                      aria-label="Close"
                      onClick={closeActionModal}
                      disabled={actionModal.submitting}
                    />
                  </div>
                  <div className="modal-body">
                    <p className="mb-3 small text-secondary">
                      Student: <strong className="text-dark">{actionModal.student.full_name}</strong>{' '}
                      (Roll: <strong className="text-dark">{actionModal.student.roll_number}</strong>)
                    </p>

                    {actionModal.error ? (
                      <div className="alert alert-danger py-2 small" role="alert">
                        {actionModal.error}
                      </div>
                    ) : null}

                    <label htmlFor="statusReasonInput" className="form-label fw-semibold small">
                      Administrative Reason / Note{' '}
                      {activeConfig.requireReason ? (
                        <span className="text-danger">*</span>
                      ) : (
                        <span className="text-muted">(Optional)</span>
                      )}
                    </label>
                    <textarea
                      id="statusReasonInput"
                      rows={3}
                      className="form-control"
                      placeholder={activeConfig.placeholder}
                      value={actionModal.reason}
                      onChange={(e) =>
                        setActionModal((prev) => ({
                          ...prev,
                          reason: e.target.value,
                          error: '',
                        }))
                      }
                      disabled={actionModal.submitting}
                      required={activeConfig.requireReason}
                    />
                  </div>
                  <div className="modal-footer">
                    <button
                      type="button"
                      className="btn btn-outline-secondary"
                      onClick={closeActionModal}
                      disabled={actionModal.submitting}
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className={`btn fw-semibold ${activeConfig.buttonClass}`}
                      disabled={actionModal.submitting}
                    >
                      {actionModal.submitting ? 'Saving...' : activeConfig.buttonLabel}
                    </button>
                  </div>
                </form>
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </AdminLayout>
  );
}
