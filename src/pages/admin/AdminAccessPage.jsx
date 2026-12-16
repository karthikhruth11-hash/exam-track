import { useCallback, useEffect, useState } from 'react';
import { PageHeader } from '@/components/common/PageHeader';
import { StatusBadge } from '@/components/common/StatusBadge';
import { AdminLayout } from '@/components/layout/AdminLayout';
import { useAuth } from '@/hooks/useAuth';
import {
  fetchAuthorizedStaff,
  fetchStaffRequests,
  reviewStaffRequest,
  updateStaffAccessRole,
} from '@/services/adminService';
import { validateEmail } from '@/utils/validators';

const STAFF_STATUS_BADGE = {
  pending_approval: { label: 'Pending Approval', variant: 'warning', icon: 'bi-hourglass-split' },
  approved: { label: 'Approved', variant: 'success', icon: 'bi-check-circle-fill' },
  rejected: { label: 'Rejected', variant: 'danger', icon: 'bi-x-circle-fill' },
  suspended: { label: 'Suspended', variant: 'danger', icon: 'bi-slash-circle-fill' },
};

/**
 * Admin Access Management view enabling approval of faculty/admin registration requests and role control.
 */
export function AdminAccessPage() {
  const { user } = useAuth();
  const [dataState, setDataState] = useState({
    loading: true,
    error: '',
    requests: [],
    staffList: [],
  });
  const [emailInput, setEmailInput] = useState('');
  const [selectedRole, setSelectedRole] = useState('admin');
  const [formError, setFormError] = useState('');
  const [feedback, setFeedback] = useState({ type: '', message: '' });
  const [submitting, setSubmitting] = useState(false);

  const [reviewModal, setReviewModal] = useState({
    open: false,
    request: null,
    action: '',
    assignedRole: 'teacher',
    reason: '',
    error: '',
    saving: false,
  });

  const loadAll = useCallback(async () => {
    setDataState((prev) => ({ ...prev, loading: true, error: '' }));
    try {
      const [requests, staffList] = await Promise.all([
        fetchStaffRequests(),
        fetchAuthorizedStaff(),
      ]);
      setDataState({ loading: false, error: '', requests, staffList });
    } catch (err) {
      setDataState({
        loading: false,
        error: err.message || 'Failed to load staff access data.',
        requests: [],
        staffList: [],
      });
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    Promise.all([fetchStaffRequests(), fetchAuthorizedStaff()])
      .then(([requests, staffList]) => {
        if (!cancelled) {
          setDataState({ loading: false, error: '', requests, staffList });
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setDataState({
            loading: false,
            error: err.message || 'Failed to load staff access data.',
            requests: [],
            staffList: [],
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  function openReviewModal(request, action) {
    setReviewModal({
      open: true,
      request,
      action,
      assignedRole: request.assigned_role || request.requested_role || 'teacher',
      reason: '',
      error: '',
      saving: false,
    });
  }

  function closeReviewModal() {
    if (reviewModal.saving) {
      return;
    }
    setReviewModal({
      open: false,
      request: null,
      action: '',
      assignedRole: 'teacher',
      reason: '',
      error: '',
      saving: false,
    });
  }

  async function handleSubmitReview(event) {
    event.preventDefault();
    if (!reviewModal.request) {
      return;
    }

    const needsReason = reviewModal.action === 'rejected' || reviewModal.action === 'suspended';
    if (needsReason && !reviewModal.reason.trim()) {
      setReviewModal((prev) => ({
        ...prev,
        error: 'Please enter a reason before rejecting or suspending this request.',
      }));
      return;
    }

    setReviewModal((prev) => ({ ...prev, saving: true, error: '' }));
    try {
      const updated = await reviewStaffRequest({
        staffId: reviewModal.request.id,
        newStatus: reviewModal.action,
        assignedRole: reviewModal.assignedRole,
        reason: reviewModal.reason,
      });

      setReviewModal({
        open: false,
        request: null,
        action: '',
        assignedRole: 'teacher',
        reason: '',
        error: '',
        saving: false,
      });

      setFeedback({
        type: 'success',
        message: `Updated ${updated.full_name} (${updated.email}) to ${
          STAFF_STATUS_BADGE[updated.status]?.label || updated.status
        }${updated.assigned_role ? ` as ${updated.assigned_role}` : ''}.`,
      });
      await loadAll();
    } catch (err) {
      setReviewModal((prev) => ({
        ...prev,
        saving: false,
        error: err.message || 'Unable to update faculty/admin status.',
      }));
    }
  }

  async function handleGrantDirectAccess(event) {
    event.preventDefault();
    setFormError('');
    setFeedback({ type: '', message: '' });

    const emailErr = validateEmail(emailInput);
    if (emailErr) {
      setFormError(emailErr);
      return;
    }

    setSubmitting(true);
    try {
      const res = await updateStaffAccessRole({
        email: emailInput,
        role: selectedRole,
      });
      setEmailInput('');
      setFeedback({
        type: 'success',
        message: `Authorized ${res.email} with ${res.role} access.`,
      });
      await loadAll();
    } catch (err) {
      setFormError(err.message || 'Could not update staff access.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRevoke(staffEmail) {
    setFeedback({ type: '', message: '' });
    try {
      await updateStaffAccessRole({ email: staffEmail, role: 'student' });
      setFeedback({
        type: 'success',
        message: `Removed administrative access for ${staffEmail}.`,
      });
      await loadAll();
    } catch (err) {
      setFeedback({
        type: 'danger',
        message: err.message || 'Could not revoke administrative access.',
      });
    }
  }

  const pendingCount = dataState.requests.filter((r) => r.status === 'pending_approval').length;

  return (
    <AdminLayout>
      <div className="d-flex flex-column gap-4">
        <PageHeader
          eyebrow="Access Control"
          title="Faculty &amp; Admin Approvals"
          description="Approve, reject, or suspend faculty and administrator registrations before they can access the Admin Dashboard."
          actions={
            <button
              type="button"
              className="btn btn-outline-primary fw-semibold"
              onClick={loadAll}
              disabled={dataState.loading}
            >
              <i className="bi bi-arrow-clockwise me-2" aria-hidden="true" />
              Refresh
            </button>
          }
        />

        {feedback.message ? (
          <div
            className={`alert ${
              feedback.type === 'success' ? 'alert-success' : 'alert-danger'
            } mb-0`}
            role="alert"
          >
            {feedback.message}
          </div>
        ) : null}

        {dataState.error ? (
          <div className="alert alert-danger mb-0" role="alert">
            {dataState.error}
          </div>
        ) : null}

        <section className="surface-card overflow-hidden">
          <div className="p-3 border-bottom bg-light-subtle d-flex align-items-center justify-content-between">
            <h2 className="h6 fw-bold mb-0">
              Faculty &amp; Admin Registration Requests
              {pendingCount > 0 ? (
                <span className="badge text-bg-warning ms-2">{pendingCount} Pending</span>
              ) : null}
            </h2>
            <span className="small text-muted">{dataState.requests.length} total requests</span>
          </div>

          {dataState.loading ? (
            <div className="p-4 text-center text-secondary">Loading registration requests...</div>
          ) : dataState.requests.length === 0 ? (
            <div className="p-4 text-secondary small">
              No faculty or administrator registration requests submitted yet. Faculty can request
              access at <code>/admin/register</code>.
            </div>
          ) : (
            <div className="table-responsive">
              <table className="table table-clean mb-0">
                <thead>
                  <tr>
                    <th scope="col">Faculty ID</th>
                    <th scope="col">Name &amp; Department</th>
                    <th scope="col">Email</th>
                    <th scope="col">Requested</th>
                    <th scope="col">Status</th>
                    <th scope="col" className="text-end">
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {dataState.requests.map((req) => {
                    const badge =
                      STAFF_STATUS_BADGE[req.status] || STAFF_STATUS_BADGE.pending_approval;

                    return (
                      <tr key={req.id}>
                        <td className="fw-bold text-primary">{req.staff_code}</td>
                        <td>
                          <div className="fw-semibold text-dark">{req.full_name}</div>
                          <div className="small text-muted">{req.department || 'No department'}</div>
                        </td>
                        <td className="small text-secondary">{req.email}</td>
                        <td className="small text-capitalize">
                          {req.assigned_role || req.requested_role}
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
                            {req.status === 'pending_approval' ? (
                              <>
                                <button
                                  type="button"
                                  className="btn btn-sm btn-success"
                                  onClick={() => openReviewModal(req, 'approved')}
                                >
                                  Approve
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-sm btn-outline-danger"
                                  onClick={() => openReviewModal(req, 'rejected')}
                                >
                                  Reject
                                </button>
                              </>
                            ) : null}

                            {req.status === 'approved' ? (
                              <button
                                type="button"
                                className="btn btn-sm btn-outline-warning text-dark"
                                onClick={() => openReviewModal(req, 'suspended')}
                              >
                                Suspend
                              </button>
                            ) : null}

                            {req.status === 'rejected' || req.status === 'suspended' ? (
                              <button
                                type="button"
                                className="btn btn-sm btn-outline-success"
                                onClick={() => openReviewModal(req, 'approved')}
                              >
                                Approve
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

        <section className="surface-card p-4">
          <h2 className="h6 fw-bold mb-3">Direct Authorization by Registered Email</h2>
          {formError ? (
            <div className="alert alert-danger py-2 small" role="alert">
              {formError}
            </div>
          ) : null}
          <form onSubmit={handleGrantDirectAccess} className="row g-3 align-items-end">
            <div className="col-md-6">
              <label htmlFor="staffEmailInput" className="form-label small fw-semibold">
                Registered Account Email
              </label>
              <input
                id="staffEmailInput"
                type="email"
                className="form-control"
                placeholder="faculty@college.edu"
                value={emailInput}
                onChange={(e) => {
                  setEmailInput(e.target.value);
                  setFormError('');
                }}
                disabled={submitting}
                required
              />
            </div>

            <div className="col-md-3">
              <label htmlFor="staffRoleSelect" className="form-label small fw-semibold">
                Role
              </label>
              <select
                id="staffRoleSelect"
                className="form-select"
                value={selectedRole}
                onChange={(e) => setSelectedRole(e.target.value)}
                disabled={submitting}
              >
                <option value="teacher">Teacher</option>
                <option value="admin">Admin</option>
              </select>
            </div>

            <div className="col-md-3 d-grid">
              <button type="submit" className="btn btn-primary fw-semibold" disabled={submitting}>
                {submitting ? 'Saving...' : 'Grant Access'}
              </button>
            </div>
          </form>
        </section>

        <section className="surface-card overflow-hidden">
          <div className="p-3 border-bottom bg-light-subtle d-flex align-items-center justify-content-between">
            <h2 className="h6 fw-bold mb-0">Currently Authorized Staff Accounts</h2>
            <span className="small text-muted">{dataState.staffList.length} active</span>
          </div>

          {!dataState.loading ? (
            <div className="table-responsive">
              <table className="table table-clean mb-0">
                <thead>
                  <tr>
                    <th scope="col">Email Address</th>
                    <th scope="col">Role</th>
                    <th scope="col">Assigned On</th>
                    <th scope="col" className="text-end">
                      Action
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {dataState.staffList.map((member) => {
                    const isSelf = member.user_id === user?.id;
                    const displayRole =
                      member.role === 'super_admin' || member.role === 'admin'
                        ? 'Admin'
                        : 'Teacher';

                    return (
                      <tr key={member.user_id}>
                        <td className="fw-semibold text-dark">{member.email}</td>
                        <td>
                          <StatusBadge
                            label={displayRole}
                            variant={displayRole === 'Admin' ? 'info' : 'neutral'}
                          />
                        </td>
                        <td className="small text-secondary">
                          {new Date(member.created_at).toLocaleString()}
                        </td>
                        <td className="text-end">
                          {isSelf ? (
                            <span className="small text-muted fw-semibold">Primary Admin</span>
                          ) : (
                            <button
                              type="button"
                              className="btn btn-sm btn-outline-danger"
                              onClick={() => handleRevoke(member.email)}
                            >
                              Revoke Access
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : null}
        </section>

        {reviewModal.open && reviewModal.request ? (
          <div
            className="modal d-block bg-dark bg-opacity-50"
            tabIndex="-1"
            role="dialog"
            aria-modal="true"
            aria-labelledby="reviewStaffModalTitle"
          >
            <div className="modal-dialog modal-dialog-centered">
              <div className="modal-content">
                <form onSubmit={handleSubmitReview}>
                  <div className="modal-header">
                    <h2 className="modal-title h5 fw-bold" id="reviewStaffModalTitle">
                      {reviewModal.action === 'approved'
                        ? 'Approve Faculty / Admin Request'
                        : reviewModal.action === 'rejected'
                          ? 'Reject Faculty / Admin Request'
                          : 'Suspend Staff Account'}
                    </h2>
                    <button
                      type="button"
                      className="btn-close"
                      aria-label="Close"
                      onClick={closeReviewModal}
                      disabled={reviewModal.saving}
                    />
                  </div>
                  <div className="modal-body">
                    <p className="small text-secondary mb-3">
                      Applicant: <strong className="text-dark">{reviewModal.request.full_name}</strong>{' '}
                      ({reviewModal.request.staff_code} &middot; {reviewModal.request.email})
                    </p>

                    {reviewModal.error ? (
                      <div className="alert alert-danger py-2 small" role="alert">
                        {reviewModal.error}
                      </div>
                    ) : null}

                    {reviewModal.action === 'approved' ? (
                      <div className="mb-3">
                        <label htmlFor="assignRoleSelect" className="form-label fw-semibold small">
                          Assign Role
                        </label>
                        <select
                          id="assignRoleSelect"
                          className="form-select"
                          value={reviewModal.assignedRole}
                          onChange={(e) =>
                            setReviewModal((prev) => ({ ...prev, assignedRole: e.target.value }))
                          }
                          disabled={reviewModal.saving}
                        >
                          <option value="teacher">Teacher / Faculty</option>
                          <option value="admin">Administrator</option>
                        </select>
                      </div>
                    ) : null}

                    <label htmlFor="staffReviewReason" className="form-label fw-semibold small">
                      Administrative Note / Reason{' '}
                      {reviewModal.action === 'approved' ? (
                        <span className="text-muted">(Optional)</span>
                      ) : (
                        <span className="text-danger">*</span>
                      )}
                    </label>
                    <textarea
                      id="staffReviewReason"
                      rows={3}
                      className="form-control"
                      placeholder={
                        reviewModal.action === 'approved'
                          ? 'Optional verification note'
                          : 'Required reason for rejecting or suspending access'
                      }
                      value={reviewModal.reason}
                      onChange={(e) =>
                        setReviewModal((prev) => ({ ...prev, reason: e.target.value, error: '' }))
                      }
                      disabled={reviewModal.saving}
                      required={reviewModal.action !== 'approved'}
                    />
                  </div>
                  <div className="modal-footer">
                    <button
                      type="button"
                      className="btn btn-outline-secondary"
                      onClick={closeReviewModal}
                      disabled={reviewModal.saving}
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className={`btn fw-semibold ${
                        reviewModal.action === 'approved'
                          ? 'btn-success'
                          : reviewModal.action === 'rejected'
                            ? 'btn-danger'
                            : 'btn-warning'
                      }`}
                      disabled={reviewModal.saving}
                    >
                      {reviewModal.saving ? 'Saving...' : 'Confirm'}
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
