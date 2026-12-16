import { useCallback, useEffect, useState } from 'react';
import { StatusBadge } from '@/components/common/StatusBadge';
import { AdminSecurityMonitor } from '@/security';

const SEVERITY_MAP = {
  critical: { label: 'Critical', variant: 'danger', icon: 'bi-exclamation-octagon-fill' },
  high: { label: 'High', variant: 'danger', icon: 'bi-shield-exclamation' },
  warning: { label: 'Warning', variant: 'warning', icon: 'bi-exclamation-triangle-fill' },
  info: { label: 'Info', variant: 'info', icon: 'bi-info-circle-fill' },
};

/**
 * Real-Time Administrator Security Alert Inbox (Phase 2).
 * Displays deduplicated alerts for repeated tab switching, terminations, unauthorized session access,
 * potential tampering, API bursts, and repeated login failures.
 */
export function AdminSecurityAlertsPanel() {
  const [statusFilter, setStatusFilter] = useState('unread');
  const [state, setState] = useState({
    loading: true,
    error: '',
    phase2Missing: false,
    alerts: [],
  });
  const [busyAlertId, setBusyAlertId] = useState('');

  const loadAlerts = useCallback(async () => {
    try {
      const res = await AdminSecurityMonitor.fetchAlerts({ status: statusFilter, limit: 40 });
      setState({
        loading: false,
        error: '',
        phase2Missing: Boolean(res.phase2Missing),
        alerts: res.alerts || [],
      });
    } catch (err) {
      setState({
        loading: false,
        error: err.message || 'Unable to load security alerts.',
        phase2Missing: false,
        alerts: [],
      });
    }
  }, [statusFilter]);

  useEffect(() => {
    let cancelled = false;
    AdminSecurityMonitor.fetchAlerts({ status: statusFilter, limit: 40 })
      .then((res) => {
        if (!cancelled) {
          setState({
            loading: false,
            error: '',
            phase2Missing: Boolean(res.phase2Missing),
            alerts: res.alerts || [],
          });
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setState({
            loading: false,
            error: err.message || 'Unable to load security alerts.',
            phase2Missing: false,
            alerts: [],
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [statusFilter]);

  async function handleUpdateAlert(alertId, nextStatus) {
    setBusyAlertId(alertId);
    try {
      await AdminSecurityMonitor.acknowledgeAlert({ alertId, status: nextStatus });
      await loadAlerts();
    } catch (err) {
      setState((prev) => ({ ...prev, error: err.message || 'Unable to update alert.' }));
    } finally {
      setBusyAlertId('');
    }
  }

  return (
    <section className="surface-card overflow-hidden">
      <div className="p-4 border-bottom d-flex flex-column flex-md-row align-items-md-center justify-content-between gap-2">
        <div>
          <h2 className="h5 fw-bold text-dark mb-1">
            <i className="bi bi-bell-fill text-danger me-2" aria-hidden="true" />
            Security Alert Center
          </h2>
          <p className="text-secondary small mb-0">
            Deduplicated administrator alerts for terminations, repeated violations, hijack blocks,
            tampering attempts, and failed logins.
          </p>
        </div>

        <div className="d-flex flex-wrap align-items-center gap-2">
          <select
            className="form-select form-select-sm"
            style={{ maxWidth: '11rem' }}
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            aria-label="Filter security alerts"
          >
            <option value="unread">Unread Alerts</option>
            <option value="all">All Alerts</option>
            <option value="acknowledged">Acknowledged</option>
            <option value="resolved">Resolved</option>
          </select>
          <button
            type="button"
            className="btn btn-sm btn-outline-primary fw-semibold"
            onClick={loadAlerts}
          >
            <i className="bi bi-arrow-clockwise me-1" aria-hidden="true" />
            Refresh
          </button>
        </div>
      </div>

      {state.phase2Missing ? (
        <div className="p-4">
          <div className="alert alert-warning mb-0 small">
            <strong>Phase 2 Migration Pending:</strong> Run{' '}
            <code>supabase/migrations/016_enterprise_exam_security_phase2.sql</code> in your
            Supabase SQL Editor to activate persistent alerts, session hijack locks, rate limiting,
            and AI risk classification storage.
          </div>
        </div>
      ) : state.error ? (
        <div className="p-4 text-danger small">{state.error}</div>
      ) : state.loading ? (
        <div className="p-4 text-center text-secondary small">Loading security alerts...</div>
      ) : state.alerts.length === 0 ? (
        <div className="p-4 text-center text-secondary small">
          No {statusFilter === 'all' ? '' : statusFilter} security alerts right now.
        </div>
      ) : (
        <div className="divide-y">
          {state.alerts.map((al) => {
            const sev = SEVERITY_MAP[al.severity] || SEVERITY_MAP.warning;
            const busy = busyAlertId === al.id;
            return (
              <div
                key={al.id}
                className="p-3 px-4 border-bottom d-flex flex-column flex-md-row align-items-md-center justify-content-between gap-2 small"
              >
                <div>
                  <div className="d-flex flex-wrap align-items-center gap-2 mb-1">
                    <StatusBadge label={sev.label} variant={sev.variant} icon={sev.icon} />
                    <strong className="text-dark">{al.title}</strong>
                    {al.roll_number ? (
                      <span className="badge text-bg-light border text-dark">
                        {al.roll_number} &middot; {al.student_name}
                      </span>
                    ) : null}
                  </div>
                  <div className="text-secondary">{al.message}</div>
                  <div className="text-muted mt-1" style={{ fontSize: '0.75rem' }}>
                    Triggered: {new Date(al.created_at).toLocaleString()} &middot; Status:{' '}
                    <span className="text-capitalize">{al.status}</span>
                  </div>
                </div>

                <div className="d-flex gap-2 flex-shrink-0">
                  {al.status === 'unread' ? (
                    <button
                      type="button"
                      className="btn btn-sm btn-outline-warning text-dark"
                      disabled={busy}
                      onClick={() => handleUpdateAlert(al.id, 'acknowledged')}
                    >
                      Acknowledge
                    </button>
                  ) : null}
                  {al.status !== 'resolved' ? (
                    <button
                      type="button"
                      className="btn btn-sm btn-outline-success"
                      disabled={busy}
                      onClick={() => handleUpdateAlert(al.id, 'resolved')}
                    >
                      Resolve
                    </button>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
