import { useCallback, useEffect, useMemo, useState } from 'react';
import { DeleteUserConfirmModal } from '@/components/admin/users/DeleteUserConfirmModal';
import { UserActivityModal } from '@/components/admin/users/UserActivityModal';
import { PageHeader } from '@/components/common/PageHeader';
import { StatusBadge } from '@/components/common/StatusBadge';
import { AdminLayout } from '@/components/layout/AdminLayout';
import { useAuth } from '@/hooks/useAuth';
import {
  fetchAdminUserLifecycleCapabilities,
  fetchAdminUsersDirectory,
  permanentlyDeleteUserAccount,
  resetUserPassword,
  setUserActiveLifecycle,
} from '@/services/userManagementService';
import { validatePassword } from '@/utils/validators';

const ROLE_BADGE_META = {
  super_admin: { label: 'Primary Admin', variant: 'danger' },
  admin: { label: 'Administrator', variant: 'info' },
  teacher: { label: 'Teacher', variant: 'neutral' },
  pending_staff: { label: 'Pending Staff', variant: 'warning' },
  student: { label: 'Student', variant: 'primary' },
};

const STATUS_BADGE_META = {
  active: { label: 'Active', variant: 'success', icon: 'bi-check-circle-fill' },
  deactivated: { label: 'Deactivated', variant: 'danger', icon: 'bi-slash-circle-fill' },
  rejected: { label: 'Rejected', variant: 'danger', icon: 'bi-x-circle-fill' },
  pending_approval: { label: 'Pending Verification', variant: 'warning', icon: 'bi-hourglass-split' },
};

function formatDate(value) {
  if (!value) return 'Never';
  return new Date(value).toLocaleString();
}

/**
 * Exclusive Administrator User Management console for activating, deactivating (with session revocation),
 * restoring, inspecting activity, and permanently deleting user accounts.
 */
export function AdminUsersPage() {
  const { role: callerRole } = useAuth();
  const isSuperAdmin = callerRole === 'super_admin';

  const [searchTerm, setSearchTerm] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');

  const [usersState, setUsersState] = useState({ loading: true, error: '', rows: [] });
  const [capabilities, setCapabilities] = useState({
    loading: true,
    reachable: false,
    hasBackendKey: false,
  });
  const [feedback, setFeedback] = useState({ type: '', message: '' });

  const [activityUser, setActivityUser] = useState(null);
  const [deleteTargetUser, setDeleteTargetUser] = useState(null);
  const [passwordModal, setPasswordModal] = useState({
    open: false,
    userRow: null,
    newPassword: '',
    reason: '',
    error: '',
    submitting: false,
  });
  const [lifecycleModal, setLifecycleModal] = useState({
    open: false,
    userRow: null,
    isActive: true,
    reason: '',
    error: '',
    submitting: false,
  });

  const loadDirectory = useCallback(async (searchVal, roleVal, statusVal) => {
    setUsersState((prev) => ({ ...prev, loading: true, error: '' }));
    try {
      const rows = await fetchAdminUsersDirectory({
        search: searchVal,
        roleFilter: roleVal,
        statusFilter: statusVal,
      });
      setUsersState({ loading: false, error: '', rows });
    } catch (err) {
      setUsersState({
        loading: false,
        error: err.message || 'Unable to load user directory. Run SQL migration 018.',
        rows: [],
      });
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetchAdminUsersDirectory({
      search: appliedSearch,
      roleFilter,
      statusFilter,
    })
      .then((rows) => {
        if (!cancelled) {
          setUsersState({ loading: false, error: '', rows });
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setUsersState({
            loading: false,
            error: err.message || 'Unable to load user directory. Run SQL migration 018.',
            rows: [],
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [appliedSearch, roleFilter, statusFilter]);

  useEffect(() => {
    let cancelled = false;
    fetchAdminUserLifecycleCapabilities().then((caps) => {
      if (!cancelled) {
        setCapabilities({ loading: false, ...caps });
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const summary = useMemo(() => {
    const rows = usersState.rows || [];
    return {
      total: rows.length,
      active: rows.filter((r) => r.is_active).length,
      deactivated: rows.filter((r) => !r.is_active && r.account_status !== 'pending_approval').length,
      pending: rows.filter((r) => r.account_status === 'pending_approval').length,
    };
  }, [usersState.rows]);

  function canManageTarget(userRow) {
    if (userRow.is_primary_admin || userRow.is_self) {
      return false;
    }
    if (['admin', 'teacher', 'pending_staff'].includes(userRow.role)) {
      return isSuperAdmin;
    }
    return true;
  }

  async function handleConfirmLifecycle(event) {
    event.preventDefault();
    const { userRow, isActive, reason } = lifecycleModal;
    if (!userRow) return;

    if (!isActive && !reason.trim()) {
      setLifecycleModal((prev) => ({
        ...prev,
        error: 'Please enter a reason before deactivating this account.',
      }));
      return;
    }

    setLifecycleModal((prev) => ({ ...prev, submitting: true, error: '' }));
    try {
      const res = await setUserActiveLifecycle({
        targetUserId: userRow.user_id,
        isActive,
        reason,
      });

      setLifecycleModal({
        open: false,
        userRow: null,
        isActive: true,
        reason: '',
        error: '',
        submitting: false,
      });

      const sessionMsg = isActive
        ? 'Account activated and restored.'
        : res?.sessionsRevoked
          ? 'Account deactivated, login banned, and active sessions invalidated.'
          : 'Account deactivated and blocked by PostgreSQL RLS.';
      setFeedback({ type: 'success', message: `${userRow.email}: ${sessionMsg}` });
      await loadDirectory(appliedSearch, roleFilter, statusFilter);
    } catch (err) {
      setLifecycleModal((prev) => ({
        ...prev,
        submitting: false,
        error: err.message || 'Unable to update user status.',
      }));
    }
  }

  async function handleConfirmPermanentDelete(payload) {
    const res = await permanentlyDeleteUserAccount(payload);
    setDeleteTargetUser(null);
    setFeedback({
      type: 'success',
      message: `Permanently deleted ${res.target_email || res.email || 'user account'} cleanly from PostgreSQL.`,
    });
    await loadDirectory(appliedSearch, roleFilter, statusFilter);
  }

  async function handleConfirmPasswordReset(event) {
    event.preventDefault();
    if (!passwordModal.userRow) return;

    const pwErr = validatePassword(passwordModal.newPassword);
    if (pwErr) {
      setPasswordModal((prev) => ({ ...prev, error: pwErr }));
      return;
    }

    setPasswordModal((prev) => ({ ...prev, submitting: true, error: '' }));
    try {
      const res = await resetUserPassword({
        targetUserId: passwordModal.userRow.user_id,
        newPassword: passwordModal.newPassword,
        reason: passwordModal.reason,
      });
      setFeedback({
        type: 'success',
        message: `Password updated manually for ${passwordModal.userRow.email}. Revoked ${
          res?.sessions_revoked ?? 0
        } active session(s).`,
      });
      setPasswordModal({
        open: false,
        userRow: null,
        newPassword: '',
        reason: '',
        error: '',
        submitting: false,
      });
    } catch (err) {
      setPasswordModal((prev) => ({
        ...prev,
        submitting: false,
        error: err.message || 'Unable to reset user password.',
      }));
    }
  }

  return (
    <AdminLayout>
      <div className="d-flex flex-column gap-4">
        <PageHeader
          eyebrow="Exclusive Administrator Control"
          title="User Lifecycle &amp; Account Security"
          description="View all registered users, inspect registration dates and activity, activate or deactivate accounts with session revocation, restore access, or permanently delete non-primary accounts."
          actions={
            <button
              type="button"
              className="btn btn-outline-primary fw-semibold"
              onClick={() => loadDirectory(appliedSearch, roleFilter, statusFilter)}
              disabled={usersState.loading}
            >
              <i className="bi bi-arrow-clockwise me-2" aria-hidden="true" />
              Refresh Users
            </button>
          }
        />

        {!capabilities.loading && capabilities.manualPostgreSqlAuth ? (
          <div className="alert alert-info small mb-0" role="status">
            <strong>Manual PostgreSQL Authentication Active:</strong> Account activation,
            deactivation with immediate session revocation, manual password resets, and permanent
            deletion run directly against encrypted PostgreSQL credentials (no Supabase Auth or
            email dependencies).
          </div>
        ) : null}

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
              aria-label="Close"
              onClick={() => setFeedback({ type: '', message: '' })}
            />
          </div>
        ) : null}

        {/* KPI Cards */}
        <div className="row g-3">
          <div className="col-6 col-md-3">
            <div className="surface-card p-3">
              <div className="small text-secondary fw-semibold">Matching Users</div>
              <div className="h4 fw-bold text-dark mb-0 mt-1">{summary.total}</div>
            </div>
          </div>
          <div className="col-6 col-md-3">
            <div className="surface-card p-3">
              <div className="small text-secondary fw-semibold">Active Accounts</div>
              <div className="h4 fw-bold text-success mb-0 mt-1">{summary.active}</div>
            </div>
          </div>
          <div className="col-6 col-md-3">
            <div className="surface-card p-3">
              <div className="small text-secondary fw-semibold">Deactivated</div>
              <div className="h4 fw-bold text-danger mb-0 mt-1">{summary.deactivated}</div>
            </div>
          </div>
          <div className="col-6 col-md-3">
            <div className="surface-card p-3">
              <div className="small text-secondary fw-semibold">Pending Verification</div>
              <div className="h4 fw-bold text-warning-emphasis mb-0 mt-1">{summary.pending}</div>
            </div>
          </div>
        </div>

        {/* Search & Filter Controls */}
        <section className="surface-card p-3 p-md-4">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setAppliedSearch(searchTerm);
            }}
            className="row g-2 align-items-end"
          >
            <div className="col-12 col-md-5">
              <label htmlFor="userMgmtSearch" className="form-label small fw-semibold mb-1">
                Search Name, Email, or Roll / Staff ID
              </label>
              <input
                id="userMgmtSearch"
                type="text"
                className="form-control"
                placeholder="e.g., 24G01A or student@college.edu"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
              />
            </div>

            <div className="col-6 col-md-2">
              <label htmlFor="userMgmtRoleFilter" className="form-label small fw-semibold mb-1">
                Role
              </label>
              <select
                id="userMgmtRoleFilter"
                className="form-select"
                value={roleFilter}
                onChange={(e) => setRoleFilter(e.target.value)}
              >
                <option value="all">All Roles</option>
                <option value="student">Students</option>
                <option value="teacher">Teachers</option>
                <option value="admin">Administrators</option>
                <option value="pending_staff">Pending Staff</option>
                <option value="super_admin">Primary Admin</option>
              </select>
            </div>

            <div className="col-6 col-md-2">
              <label htmlFor="userMgmtStatusFilter" className="form-label small fw-semibold mb-1">
                Status
              </label>
              <select
                id="userMgmtStatusFilter"
                className="form-select"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
              >
                <option value="all">All Statuses</option>
                <option value="active">Active</option>
                <option value="deactivated">Deactivated</option>
                <option value="pending_approval">Pending</option>
              </select>
            </div>

            <div className="col-12 col-md-3 d-flex gap-2">
              <button type="submit" className="btn btn-primary fw-semibold flex-grow-1">
                Filter
              </button>
              <button
                type="button"
                className="btn btn-outline-secondary"
                onClick={() => {
                  setSearchTerm('');
                  setAppliedSearch('');
                  setRoleFilter('all');
                  setStatusFilter('all');
                }}
              >
                Reset
              </button>
            </div>
          </form>
        </section>

        {/* Directory Table */}
        <section className="surface-card overflow-hidden">
          {usersState.error ? (
            <div className="p-4 text-danger small">{usersState.error}</div>
          ) : usersState.loading ? (
            <div className="p-5 text-center text-secondary small">Loading registered users...</div>
          ) : usersState.rows.length === 0 ? (
            <div className="p-5 text-center text-secondary small">
              No users match the selected filters.
            </div>
          ) : (
            <div className="table-responsive">
              <table className="table table-clean mb-0 small">
                <thead>
                  <tr>
                    <th scope="col">User</th>
                    <th scope="col">Role &amp; ID</th>
                    <th scope="col">Registered / Last Sign In</th>
                    <th scope="col">Status</th>
                    <th scope="col" className="text-end">
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {usersState.rows.map((u) => {
                    const roleMeta = ROLE_BADGE_META[u.role] || { label: u.role, variant: 'neutral' };
                    const statusMeta =
                      STATUS_BADGE_META[u.account_status] || STATUS_BADGE_META.active;
                    const manageable = canManageTarget(u);

                    return (
                      <tr key={u.user_id}>
                        <td>
                          <div className="fw-semibold text-dark">
                            {u.full_name}
                            {u.is_self ? (
                              <span className="badge text-bg-secondary ms-2">You</span>
                            ) : null}
                          </div>
                          <div className="text-secondary">{u.email}</div>
                          <div className="text-muted">
                            {u.email_confirmed_at ? 'PostgreSQL Verified' : 'Direct Account'} &middot;{' '}
                            {u.exam_attempts_count ?? 0} attempt(s)
                          </div>
                        </td>
                        <td>
                          <div className="mb-1">
                            <StatusBadge label={roleMeta.label} variant={roleMeta.variant} />
                          </div>
                          <div className="text-secondary fw-semibold">{u.identifier || '—'}</div>
                        </td>
                        <td>
                          <div className="text-dark">Reg: {formatDate(u.created_at)}</div>
                          <div className="text-muted">Login: {formatDate(u.last_sign_in_at)}</div>
                        </td>
                        <td>
                          <StatusBadge
                            label={statusMeta.label}
                            variant={statusMeta.variant}
                            icon={statusMeta.icon}
                          />
                          {u.status_reason ? (
                            <div className="text-muted mt-1" style={{ maxWidth: '14rem' }}>
                              {u.status_reason}
                            </div>
                          ) : null}
                        </td>
                        <td className="text-end">
                          <div className="d-inline-flex flex-wrap justify-content-end gap-1">
                            <button
                              type="button"
                              className="btn btn-sm btn-outline-secondary"
                              onClick={() => setActivityUser(u)}
                            >
                              Activity
                            </button>

                            {manageable ? (
                              <>
                                {u.is_active ? (
                                  <button
                                    type="button"
                                    className="btn btn-sm btn-outline-warning text-dark"
                                    onClick={() =>
                                      setLifecycleModal({
                                        open: true,
                                        userRow: u,
                                        isActive: false,
                                        reason: '',
                                        error: '',
                                        submitting: false,
                                      })
                                    }
                                  >
                                    Deactivate
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    className="btn btn-sm btn-success"
                                    onClick={() =>
                                      setLifecycleModal({
                                        open: true,
                                        userRow: u,
                                        isActive: true,
                                        reason: '',
                                        error: '',
                                        submitting: false,
                                      })
                                    }
                                  >
                                    {u.account_status === 'pending_approval' ? 'Activate' : 'Restore'}
                                  </button>
                                )}

                                <button
                                  type="button"
                                  className="btn btn-sm btn-outline-primary"
                                  onClick={() =>
                                    setPasswordModal({
                                      open: true,
                                      userRow: u,
                                      newPassword: '',
                                      reason: '',
                                      error: '',
                                      submitting: false,
                                    })
                                  }
                                >
                                  Reset Password
                                </button>

                                <button
                                  type="button"
                                  className="btn btn-sm btn-outline-danger"
                                  onClick={() => setDeleteTargetUser(u)}
                                >
                                  Delete
                                </button>
                              </>
                            ) : (
                              <span className="badge text-bg-light border text-secondary align-self-center">
                                Protected
                              </span>
                            )}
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

        {activityUser ? (
          <UserActivityModal userRow={activityUser} onClose={() => setActivityUser(null)} />
        ) : null}

        {deleteTargetUser ? (
          <DeleteUserConfirmModal
            userRow={deleteTargetUser}
            onClose={() => setDeleteTargetUser(null)}
            onConfirmDelete={handleConfirmPermanentDelete}
          />
        ) : null}

        {lifecycleModal.open && lifecycleModal.userRow ? (
          <div
            className="modal d-block bg-dark bg-opacity-50"
            tabIndex="-1"
            role="dialog"
            aria-modal="true"
            aria-labelledby="lifecycleModalTitle"
          >
            <div className="modal-dialog modal-dialog-centered">
              <div className="modal-content">
                <form onSubmit={handleConfirmLifecycle}>
                  <div className="modal-header">
                    <h2 className="modal-title h5 fw-bold" id="lifecycleModalTitle">
                      {lifecycleModal.isActive
                        ? 'Activate / Restore User Account'
                        : 'Deactivate User Account'}
                    </h2>
                    <button
                      type="button"
                      className="btn-close"
                      aria-label="Close"
                      disabled={lifecycleModal.submitting}
                      onClick={() =>
                        setLifecycleModal({
                          open: false,
                          userRow: null,
                          isActive: true,
                          reason: '',
                          error: '',
                          submitting: false,
                        })
                      }
                    />
                  </div>
                  <div className="modal-body d-flex flex-column gap-3">
                    <p className="small text-secondary mb-0">
                      Account: <strong>{lifecycleModal.userRow.full_name}</strong> (
                      {lifecycleModal.userRow.email})
                    </p>
                    {!lifecycleModal.isActive ? (
                      <div className="alert alert-warning py-2 small mb-0">
                        Deactivating preserves all database records while immediately blocking login,
                        protected APIs, and active sessions. You can restore access at any time.
                      </div>
                    ) : null}
                    {lifecycleModal.error ? (
                      <div className="alert alert-danger py-2 small mb-0" role="alert">
                        {lifecycleModal.error}
                      </div>
                    ) : null}
                    <div>
                      <label htmlFor="lifecycleReasonInput" className="form-label small fw-semibold">
                        Administrative Reason{' '}
                        {!lifecycleModal.isActive ? (
                          <span className="text-danger">*</span>
                        ) : (
                          <span className="text-muted">(Optional)</span>
                        )}
                      </label>
                      <textarea
                        id="lifecycleReasonInput"
                        rows={3}
                        className="form-control"
                        placeholder={
                          lifecycleModal.isActive
                            ? 'Optional note for restoring account access'
                            : 'Required reason for deactivating this account'
                        }
                        value={lifecycleModal.reason}
                        onChange={(e) =>
                          setLifecycleModal((prev) => ({
                            ...prev,
                            reason: e.target.value,
                            error: '',
                          }))
                        }
                        disabled={lifecycleModal.submitting}
                        required={!lifecycleModal.isActive}
                      />
                    </div>
                  </div>
                  <div className="modal-footer">
                    <button
                      type="button"
                      className="btn btn-outline-secondary"
                      disabled={lifecycleModal.submitting}
                      onClick={() =>
                        setLifecycleModal({
                          open: false,
                          userRow: null,
                          isActive: true,
                          reason: '',
                          error: '',
                          submitting: false,
                        })
                      }
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className={`btn fw-semibold ${
                        lifecycleModal.isActive ? 'btn-success' : 'btn-warning'
                      }`}
                      disabled={lifecycleModal.submitting}
                    >
                      {lifecycleModal.submitting
                        ? 'Applying...'
                        : lifecycleModal.isActive
                          ? 'Confirm Activation'
                          : 'Confirm Deactivation'}
                    </button>
                  </div>
                </form>
              </div>
            </div>
          </div>
        ) : null}

        {passwordModal.open && passwordModal.userRow ? (
          <div
            className="modal d-block bg-dark bg-opacity-50"
            tabIndex="-1"
            role="dialog"
            aria-modal="true"
            aria-labelledby="resetPasswordModalTitle"
          >
            <div className="modal-dialog modal-dialog-centered">
              <div className="modal-content">
                <form onSubmit={handleConfirmPasswordReset}>
                  <div className="modal-header">
                    <h2 className="modal-title h5 fw-bold" id="resetPasswordModalTitle">
                      Reset User Password Manually
                    </h2>
                    <button
                      type="button"
                      className="btn-close"
                      aria-label="Close"
                      disabled={passwordModal.submitting}
                      onClick={() =>
                        setPasswordModal({
                          open: false,
                          userRow: null,
                          newPassword: '',
                          reason: '',
                          error: '',
                          submitting: false,
                        })
                      }
                    />
                  </div>
                  <div className="modal-body d-flex flex-column gap-3">
                    <p className="small text-secondary mb-0">
                      Account: <strong>{passwordModal.userRow.full_name}</strong> (
                      {passwordModal.userRow.email})
                    </p>
                    <div className="alert alert-info py-2 small mb-0">
                      Sets a new bcrypt-encrypted password directly in PostgreSQL and revokes all
                      existing sessions for this user.
                    </div>
                    {passwordModal.error ? (
                      <div className="alert alert-danger py-2 small mb-0" role="alert">
                        {passwordModal.error}
                      </div>
                    ) : null}
                    <div>
                      <label htmlFor="adminResetNewPw" className="form-label small fw-semibold">
                        New Temporary Password <span className="text-danger">*</span>
                      </label>
                      <input
                        id="adminResetNewPw"
                        type="text"
                        className="form-control"
                        placeholder="Minimum 8 chars (A-Z, a-z, 0-9)"
                        value={passwordModal.newPassword}
                        onChange={(e) =>
                          setPasswordModal((prev) => ({
                            ...prev,
                            newPassword: e.target.value,
                            error: '',
                          }))
                        }
                        disabled={passwordModal.submitting}
                        required
                      />
                    </div>
                    <div>
                      <label htmlFor="adminResetReason" className="form-label small fw-semibold">
                        Audit Note <span className="text-muted">(Optional)</span>
                      </label>
                      <input
                        id="adminResetReason"
                        type="text"
                        className="form-control"
                        placeholder="e.g., Student requested manual password reset"
                        value={passwordModal.reason}
                        onChange={(e) =>
                          setPasswordModal((prev) => ({
                            ...prev,
                            reason: e.target.value,
                            error: '',
                          }))
                        }
                        disabled={passwordModal.submitting}
                      />
                    </div>
                  </div>
                  <div className="modal-footer">
                    <button
                      type="button"
                      className="btn btn-outline-secondary"
                      disabled={passwordModal.submitting}
                      onClick={() =>
                        setPasswordModal({
                          open: false,
                          userRow: null,
                          newPassword: '',
                          reason: '',
                          error: '',
                          submitting: false,
                        })
                      }
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="btn btn-primary fw-semibold"
                      disabled={passwordModal.submitting}
                    >
                      {passwordModal.submitting ? 'Saving...' : 'Update Password'}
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
