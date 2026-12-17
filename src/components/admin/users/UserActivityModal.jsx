import { useEffect, useState } from 'react';
import { StatusBadge } from '@/components/common/StatusBadge';
import { fetchAdminUserActivity } from '@/services/userManagementService';

function formatDateTime(value) {
  if (!value) return 'Never';
  return new Date(value).toLocaleString();
}

/**
 * Displays complete user registration details, status, audit events, and security history.
 */
export function UserActivityModal({ userRow, onClose }) {
  const [state, setState] = useState({
    loading: true,
    error: '',
    activity: { audit_logs: [], security_events: [] },
  });

  useEffect(() => {
    if (!userRow?.user_id) return undefined;
    let cancelled = false;

    fetchAdminUserActivity(userRow.user_id)
      .then((activity) => {
        if (!cancelled) {
          setState({ loading: false, error: '', activity });
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setState({
            loading: false,
            error: err.message || 'Unable to load account activity.',
            activity: { audit_logs: [], security_events: [] },
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [userRow?.user_id]);

  const auditLogs = state.activity?.audit_logs || [];
  const securityEvents = state.activity?.security_events || [];

  return (
    <div
      className="modal d-block bg-dark bg-opacity-50"
      tabIndex="-1"
      role="dialog"
      aria-modal="true"
      aria-labelledby="userActivityModalTitle"
    >
      <div className="modal-dialog modal-xl modal-dialog-centered modal-dialog-scrollable">
        <div className="modal-content">
          <div className="modal-header">
            <div>
              <h2 className="modal-title h5 fw-bold mb-0" id="userActivityModalTitle">
                User Account Details &amp; Activity Trail
              </h2>
              <span className="small text-secondary">
                {userRow.full_name} &middot; {userRow.email}
              </span>
            </div>
            <button type="button" className="btn-close" aria-label="Close" onClick={onClose} />
          </div>

          <div className="modal-body d-flex flex-column gap-4">
            <dl className="row small g-2 mb-0 p-3 rounded-3 bg-light-subtle border">
              <dt className="col-sm-3 text-secondary">User ID</dt>
              <dd className="col-sm-9 font-monospace mb-0">{userRow.user_id}</dd>

              <dt className="col-sm-3 text-secondary">Identifier (Roll / Staff ID)</dt>
              <dd className="col-sm-9 fw-semibold mb-0">{userRow.identifier || '—'}</dd>

              <dt className="col-sm-3 text-secondary">Role &amp; State</dt>
              <dd className="col-sm-9 mb-0 d-flex align-items-center gap-2">
                <StatusBadge label={userRow.role} variant="info" />
                <StatusBadge
                  label={userRow.is_active ? 'Active' : 'Deactivated'}
                  variant={userRow.is_active ? 'success' : 'danger'}
                />
              </dd>

              <dt className="col-sm-3 text-secondary">Registered On</dt>
              <dd className="col-sm-9 mb-0">{formatDateTime(userRow.created_at)}</dd>

              <dt className="col-sm-3 text-secondary">Email Confirmed</dt>
              <dd className="col-sm-9 mb-0">{formatDateTime(userRow.email_confirmed_at)}</dd>

              <dt className="col-sm-3 text-secondary">Last Sign In</dt>
              <dd className="col-sm-9 mb-0">{formatDateTime(userRow.last_sign_in_at)}</dd>

              {userRow.status_reason ? (
                <>
                  <dt className="col-sm-3 text-secondary">Status Note</dt>
                  <dd className="col-sm-9 text-danger mb-0">{userRow.status_reason}</dd>
                </>
              ) : null}
            </dl>

            {state.error ? (
              <div className="alert alert-warning py-2 small mb-0">{state.error}</div>
            ) : null}

            <section>
              <h3 className="h6 fw-bold mb-2">Administrative &amp; Lifecycle Audit Events</h3>
              {state.loading ? (
                <p className="text-secondary small mb-0">Loading audit events...</p>
              ) : auditLogs.length === 0 ? (
                <p className="text-secondary small mb-0">No administrative audit events recorded.</p>
              ) : (
                <div className="table-responsive border rounded-3">
                  <table className="table table-sm table-clean mb-0 small">
                    <thead>
                      <tr>
                        <th>Action</th>
                        <th>Table</th>
                        <th>Actor</th>
                        <th>Reason</th>
                        <th className="text-end">Timestamp</th>
                      </tr>
                    </thead>
                    <tbody>
                      {auditLogs.map((log) => (
                        <tr key={log.id}>
                          <td className="fw-semibold text-dark">{log.action}</td>
                          <td className="text-secondary">{log.target_table}</td>
                          <td>{log.actor_role || 'system'}</td>
                          <td className="text-secondary">{log.reason || '—'}</td>
                          <td className="text-end text-muted">{formatDateTime(log.created_at)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            {securityEvents.length > 0 ? (
              <section>
                <h3 className="h6 fw-bold mb-2">Recent Examination Security Events</h3>
                <div className="table-responsive border rounded-3">
                  <table className="table table-sm table-clean mb-0 small">
                    <thead>
                      <tr>
                        <th>Event Type</th>
                        <th>Strike #</th>
                        <th className="text-end">Occurred At</th>
                      </tr>
                    </thead>
                    <tbody>
                      {securityEvents.map((ev) => (
                        <tr key={ev.id}>
                          <td className="fw-semibold text-dark">{ev.event_type}</td>
                          <td>{ev.warning_number ?? 0}</td>
                          <td className="text-end text-muted">{formatDateTime(ev.occurred_at)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            ) : null}
          </div>

          <div className="modal-footer">
            <button type="button" className="btn btn-primary fw-semibold" onClick={onClose}>
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
