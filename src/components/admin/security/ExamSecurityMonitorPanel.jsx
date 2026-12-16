import { useCallback, useEffect, useState } from 'react';
import { AttemptSecurityTimelineModal } from '@/components/admin/security/AttemptSecurityTimelineModal';
import { StatusBadge } from '@/components/common/StatusBadge';
import { AdminSecurityMonitor } from '@/security';
import {
  fetchAdminAttemptSecurityEvents,
  isMissingSecurityMigrationError,
} from '@/services/examSecurityService';

const SECURITY_STATUS_BADGES = {
  monitoring: { label: 'Active / Clean', variant: 'info', icon: 'bi-shield-check' },
  warned_1: { label: 'Warning 1/2', variant: 'warning', icon: 'bi-exclamation-triangle-fill' },
  final_warning_2: { label: 'Final Warning 2/2', variant: 'danger', icon: 'bi-exclamation-octagon-fill' },
  terminated: { label: 'Terminated', variant: 'danger', icon: 'bi-shield-x' },
  completed_clean: { label: 'Completed Clean', variant: 'success', icon: 'bi-check-circle-fill' },
};

const RISK_LEVEL_BADGES = {
  CRITICAL: { label: 'CRITICAL', variant: 'danger' },
  HIGH: { label: 'HIGH', variant: 'danger' },
  MEDIUM: { label: 'MEDIUM', variant: 'warning' },
  LOW: { label: 'LOW', variant: 'success' },
};

/**
 * Reusable live examination security monitoring panel for Admin Security & Examinations consoles.
 */
export function ExamSecurityMonitorPanel({
  schedules = [],
  defaultScheduleId = '',
  showScheduleFilter = true,
}) {
  const [scheduleFilter, setScheduleFilter] = useState(defaultScheduleId || '');
  const [statusFilter, setStatusFilter] = useState('all');
  const [searchTerm, setSearchTerm] = useState('');
  const [autoRefresh, setAutoRefresh] = useState(true);

  const [overview, setOverview] = useState(null);
  const [rowsState, setRowsState] = useState({
    loading: true,
    error: '',
    migrationMissing: false,
    rows: [],
  });

  const [timelineState, setTimelineState] = useState({
    target: null,
    loading: false,
    error: '',
    events: [],
  });

  const activeScheduleId = showScheduleFilter ? scheduleFilter : defaultScheduleId || '';

  const loadSecurityMonitor = useCallback(async () => {
    try {
      const [ov, rows] = await Promise.all([
        AdminSecurityMonitor.fetchIntelligenceSummary(activeScheduleId || null),
        AdminSecurityMonitor.fetchMonitorRows({
          examScheduleId: activeScheduleId || null,
          statusFilter,
          search: searchTerm.trim(),
        }),
      ]);
      setOverview(ov);
      setRowsState({
        loading: false,
        error: '',
        migrationMissing: false,
        rows,
      });
    } catch (err) {
      setRowsState({
        loading: false,
        error: err.message || 'Unable to load examination security monitor.',
        migrationMissing: isMissingSecurityMigrationError(err),
        rows: [],
      });
    }
  }, [activeScheduleId, statusFilter, searchTerm]);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      AdminSecurityMonitor.fetchIntelligenceSummary(activeScheduleId || null),
      AdminSecurityMonitor.fetchMonitorRows({
        examScheduleId: activeScheduleId || null,
        statusFilter,
        search: searchTerm.trim(),
      }),
    ])
      .then(([ov, rows]) => {
        if (!cancelled) {
          setOverview(ov);
          setRowsState({ loading: false, error: '', migrationMissing: false, rows });
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setRowsState({
            loading: false,
            error: err.message || 'Unable to load examination security monitor.',
            migrationMissing: isMissingSecurityMigrationError(err),
            rows: [],
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [activeScheduleId, statusFilter, searchTerm]);

  useEffect(() => {
    if (!autoRefresh || rowsState.migrationMissing) {
      return undefined;
    }
    const timer = window.setInterval(() => {
      loadSecurityMonitor();
    }, 10000);
    return () => window.clearInterval(timer);
  }, [autoRefresh, rowsState.migrationMissing, loadSecurityMonitor]);

  async function handleInspectTimeline(row) {
    setTimelineState({ target: row, loading: true, error: '', events: [] });
    try {
      const events = await fetchAdminAttemptSecurityEvents(row.attempt_id);
      setTimelineState({ target: row, loading: false, error: '', events });
    } catch (err) {
      setTimelineState({
        target: row,
        loading: false,
        error: err.message || 'Unable to load candidate security event timeline.',
        events: [],
      });
    }
  }

  return (
    <section className="surface-card overflow-hidden">
      <div className="p-4 border-bottom d-flex flex-column flex-md-row align-items-md-center justify-content-between gap-2">
        <div>
          <h2 className="h5 fw-bold text-dark mb-1">
            <i className="bi bi-shield-lock-fill text-primary me-2" aria-hidden="true" />
            Real-Time Exam Security &amp; Violation Monitor
          </h2>
          <p className="text-secondary small mb-0">
            Tracks live examination attempts, tab switches, fullscreen exits, restricted actions,
            and automatic terminations.
          </p>
        </div>

        <div className="d-flex flex-wrap align-items-center gap-2">
          <div className="form-check form-switch mb-0 small me-2">
            <input
              id="secAutoRefreshToggle"
              type="checkbox"
              className="form-check-input"
              checked={autoRefresh}
              onChange={(e) => setAutoRefresh(e.target.checked)}
            />
            <label htmlFor="secAutoRefreshToggle" className="form-check-label text-secondary">
              Live Auto-Refresh (10s)
            </label>
          </div>
          <button
            type="button"
            className="btn btn-sm btn-outline-primary fw-semibold"
            onClick={loadSecurityMonitor}
          >
            <i className="bi bi-arrow-clockwise me-1" aria-hidden="true" />
            Refresh
          </button>
        </div>
      </div>

      {rowsState.migrationMissing ? (
        <div className="p-4">
          <div className="alert alert-warning mb-0 small">
            <strong>Database Migration Pending:</strong> Run{' '}
            <code>supabase/migrations/015_dynamic_exam_security_protocol.sql</code> in your Supabase
            SQL Editor to activate persistent server-side security monitoring and violation logs.
          </div>
        </div>
      ) : (
        <>
          {/* Live Security KPI Row */}
          {overview ? (
            <div className="p-4 border-bottom bg-light-subtle">
              <div className="row g-3">
                <div className="col-6 col-md-3">
                  <div className="bg-white border rounded-3 p-3 h-100">
                    <div className="text-secondary small">Active Candidates</div>
                    <div className="h4 fw-bold text-primary mb-0">
                      {overview.active_attempts_count ?? 0}
                    </div>
                    <div className="text-muted" style={{ fontSize: '0.75rem' }}>
                      {overview.active_exams_count ?? 0} active exam window(s)
                    </div>
                  </div>
                </div>
                <div className="col-6 col-md-3">
                  <div className="bg-white border rounded-3 p-3 h-100">
                    <div className="text-secondary small">Tab-Switch Violations</div>
                    <div className="h4 fw-bold text-warning-emphasis mb-0">
                      {overview.total_tab_switches ?? 0}
                    </div>
                    <div className="text-muted" style={{ fontSize: '0.75rem' }}>
                      Across {overview.monitored_sessions_count ?? 0} session(s)
                    </div>
                  </div>
                </div>
                <div className="col-6 col-md-3">
                  <div className="bg-white border rounded-3 p-3 h-100">
                    <div className="text-secondary small">Fullscreen Exits</div>
                    <div className="h4 fw-bold text-dark mb-0">
                      {overview.total_fullscreen_exits ?? 0}
                    </div>
                    <div className="text-muted" style={{ fontSize: '0.75rem' }}>
                      {overview.total_violations_count ?? 0} total security events
                    </div>
                  </div>
                </div>
                <div className="col-6 col-md-3">
                  <div className="bg-white border rounded-3 p-3 h-100">
                    <div className="text-secondary small">Auto-Terminated</div>
                    <div className="h4 fw-bold text-danger mb-0">
                      {overview.terminated_count ?? 0}
                    </div>
                    <div className="text-muted" style={{ fontSize: '0.75rem' }}>
                      {overview.warned_sessions_count ?? 0} warned &middot;{' '}
                      {overview.repeated_violators_count ?? 0} repeated
                    </div>
                  </div>
                </div>
                {overview.network_interruptions_total !== undefined ? (
                  <div className="col-12">
                    <div className="d-flex flex-wrap gap-3 small text-secondary pt-1">
                      <span>
                        Network Drops (non-punitive):{' '}
                        <strong className="text-dark">{overview.network_interruptions_total ?? 0}</strong>
                      </span>
                      <span>
                        Concurrent Blocks:{' '}
                        <strong className="text-dark">{overview.session_duplications_total ?? 0}</strong>
                      </span>
                      <span>
                        Tamper Flags:{' '}
                        <strong className={overview.tamper_attempts_total > 0 ? 'text-danger' : 'text-dark'}>
                          {overview.tamper_attempts_total ?? 0}
                        </strong>
                      </span>
                      <span>
                        High/Critical Risk:{' '}
                        <strong className="text-danger">
                          {(overview.high_risk_sessions_count ?? 0) + (overview.critical_risk_sessions_count ?? 0)}
                        </strong>
                      </span>
                    </div>
                  </div>
                ) : null}
              </div>
            </div>
          ) : null}

          {/* Filters */}
          <div className="p-3 border-bottom d-flex flex-wrap gap-2 align-items-center bg-white">
            {showScheduleFilter ? (
              <select
                className="form-select form-select-sm"
                style={{ maxWidth: '16rem' }}
                value={scheduleFilter}
                onChange={(e) => setScheduleFilter(e.target.value)}
                aria-label="Filter by examination"
              >
                <option value="">All Scheduled Examinations</option>
                {schedules.map((sch) => (
                  <option key={sch.id} value={sch.id}>
                    {sch.title}
                  </option>
                ))}
              </select>
            ) : null}

            <select
              className="form-select form-select-sm"
              style={{ maxWidth: '13rem' }}
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              aria-label="Filter by security status"
            >
              <option value="all">All Security States</option>
              <option value="active">Active (In Progress)</option>
              <option value="warned">Warned (1–2 Strikes)</option>
              <option value="terminated">Auto-Terminated</option>
              <option value="high_risk">High / Critical AI Risk</option>
              <option value="clean">Clean (0 Violations)</option>
            </select>

            <input
              type="search"
              className="form-control form-control-sm"
              style={{ maxWidth: '15rem' }}
              placeholder="Search roll no. or name..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              aria-label="Search student roll number or name"
            />
          </div>

          {rowsState.error ? (
            <div className="p-4 text-danger small">{rowsState.error}</div>
          ) : rowsState.loading ? (
            <div className="p-5 text-center text-secondary small">Loading security telemetry...</div>
          ) : rowsState.rows.length === 0 ? (
            <div className="p-5 text-center text-secondary small">
              No monitored examination attempts match the selected filters yet.
            </div>
          ) : (
            <div className="table-responsive">
              <table className="table table-clean mb-0 small">
                <thead>
                  <tr>
                    <th>Candidate</th>
                    <th>Examination</th>
                    <th>Attempt</th>
                    <th>Security Status</th>
                    <th>AI Risk</th>
                    <th>Tab Switches</th>
                    <th>Fullscreen Exits</th>
                    <th>Net / Tamper</th>
                    <th>Termination Reason</th>
                    <th className="text-end">History</th>
                  </tr>
                </thead>
                <tbody>
                  {rowsState.rows.map((row) => {
                    const secBadge =
                      SECURITY_STATUS_BADGES[row.security_status] ||
                      SECURITY_STATUS_BADGES.monitoring;
                    const riskKey = row.ai_risk_level || (row.is_terminated ? 'CRITICAL' : 'LOW');
                    const riskBadge = RISK_LEVEL_BADGES[riskKey] || RISK_LEVEL_BADGES.LOW;

                    return (
                      <tr key={row.security_session_id}>
                        <td>
                          <div className="fw-bold text-primary">{row.roll_number}</div>
                          <div className="fw-semibold text-dark">{row.full_name}</div>
                        </td>
                        <td>
                          <div className="fw-semibold text-dark">{row.exam_title}</div>
                          <div className="text-secondary">{row.quiz_set_title}</div>
                        </td>
                        <td className="text-capitalize text-secondary">
                          {String(row.attempt_status || '').replace('_', ' ')}
                        </td>
                        <td>
                          <StatusBadge
                            label={secBadge.label}
                            variant={secBadge.variant}
                            icon={secBadge.icon}
                          />
                        </td>
                        <td>
                          <StatusBadge label={riskBadge.label} variant={riskBadge.variant} />
                        </td>
                        <td className="fw-semibold">
                          <span className={row.tab_violation_count > 0 ? 'text-danger' : 'text-dark'}>
                            {row.tab_violation_count} / {row.max_tab_violations}
                          </span>
                        </td>
                        <td className="fw-semibold">
                          <span
                            className={row.fullscreen_violation_count > 0 ? 'text-warning-emphasis' : 'text-dark'}
                          >
                            {row.fullscreen_violation_count} / {row.max_fullscreen_violations}
                          </span>
                        </td>
                        <td className="text-secondary">
                          <div>Events: {row.total_violation_count}</div>
                          <div style={{ fontSize: '0.73rem' }}>
                            Net: {row.network_interruptions_count ?? 0} &middot; Tamper:{' '}
                            {row.tamper_attempt_count ?? 0}
                          </div>
                        </td>
                        <td className="text-secondary">
                          {row.termination_reason ? (
                            <span className="text-danger fw-semibold">{row.termination_reason}</span>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td className="text-end">
                          <button
                            type="button"
                            className="btn btn-sm btn-outline-primary"
                            onClick={() => handleInspectTimeline(row)}
                          >
                            <i className="bi bi-clock-history me-1" aria-hidden="true" />
                            View Logs
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {timelineState.target ? (
        <AttemptSecurityTimelineModal
          candidateRow={timelineState.target}
          events={timelineState.events}
          loading={timelineState.loading}
          error={timelineState.error}
          onRiskUpdated={loadSecurityMonitor}
          onClose={() => setTimelineState({ target: null, loading: false, error: '', events: [] })}
        />
      ) : null}
    </section>
  );
}
