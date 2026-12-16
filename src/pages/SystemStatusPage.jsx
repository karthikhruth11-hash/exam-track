import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { PageHeader } from '@/components/common/PageHeader';
import { StatusBadge } from '@/components/common/StatusBadge';
import { DEVELOPMENT_PHASES } from '@/config/appConfig';
import { useAuth } from '@/hooks/useAuth';
import { getSupabaseConfigStatus } from '@/lib/supabaseClient';
import { checkDatabaseConnection, runStaffSecurityAudit } from '@/services/systemService';

function testLocalStorageAvailability() {
  const probeKey = '__examtrack_storage_probe__';
  try {
    window.localStorage.setItem(probeKey, 'ok');
    const value = window.localStorage.getItem(probeKey);
    window.localStorage.removeItem(probeKey);
    return value === 'ok';
  } catch {
    return false;
  }
}

/**
 * Live runtime diagnostic page verifying frontend setup, Supabase PostgreSQL schema, and roadmap.
 */
export function SystemStatusPage() {
  const { isAuthenticated, role } = useAuth();
  const isStaff = role === 'super_admin' || role === 'admin' || role === 'teacher';
  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );
  const [storageReady] = useState(() => testLocalStorageAvailability());
  const supabaseStatus = getSupabaseConfigStatus();
  const [dbState, setDbState] = useState({
    loading: true,
    result: null,
  });
  const [secAudit, setSecAudit] = useState({
    loading: false,
    error: '',
    report: null,
  });

  const runDbCheck = useCallback(async () => {
    setDbState((prev) => ({ ...prev, loading: true }));
    const result = await checkDatabaseConnection();
    setDbState({ loading: false, result });
  }, []);

  async function handleRunSecurityAudit() {
    setSecAudit({ loading: true, error: '', report: null });
    try {
      const report = await runStaffSecurityAudit();
      setSecAudit({ loading: false, error: '', report });
    } catch (err) {
      setSecAudit({
        loading: false,
        error: err.message || 'Security audit RPC not available yet. Run SQL migration 012.',
        report: null,
      });
    }
  }

  useEffect(() => {
    let cancelled = false;
    checkDatabaseConnection().then((result) => {
      if (!cancelled) {
        setDbState({ loading: false, result });
      }
    });

    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      cancelled = true;
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  const dbResult = dbState.result;

  let dbBadge = 'Checking...';
  let dbVariant = 'info';
  let dbDetail = 'Checking Supabase PostgreSQL connection...';
  let dbPassed = false;

  if (!dbState.loading && dbResult) {
    dbDetail = dbResult.message;
    if (dbResult.schemaReady) {
      dbBadge = `${dbResult.tablesFound}/${dbResult.expectedTables} Tables`;
      dbVariant = 'success';
      dbPassed = true;
    } else if (!dbResult.configured) {
      dbBadge = 'Env Needed';
      dbVariant = 'warning';
    } else {
      dbBadge = 'Attention';
      dbVariant = 'danger';
    }
  }

  const diagnosticChecks = [
    {
      name: 'Vite Runtime Mode',
      detail: `Running in "${import.meta.env.MODE}" mode`,
      passed: true,
      badge: 'Active',
      variant: 'success',
    },
    {
      name: 'Client Network Connection',
      detail: isOnline ? 'Browser reports online connectivity' : 'Browser is currently offline',
      passed: isOnline,
      badge: isOnline ? 'Online' : 'Offline',
      variant: isOnline ? 'success' : 'warning',
    },
    {
      name: 'Browser Local Storage',
      detail: storageReady
        ? 'Read/write verified for future exam autosave recovery'
        : 'LocalStorage unavailable in current browser context',
      passed: storageReady,
      badge: storageReady ? 'Available' : 'Blocked',
      variant: storageReady ? 'success' : 'danger',
    },
    {
      name: 'Supabase Environment (.env)',
      detail: supabaseStatus.isConfigured
        ? `Configured for host: ${supabaseStatus.maskedHost}`
        : 'Copy .env.example to .env and add VITE_SUPABASE_URL & VITE_SUPABASE_ANON_KEY',
      passed: supabaseStatus.isConfigured,
      badge: supabaseStatus.isConfigured ? 'Configured' : 'Not Set',
      variant: supabaseStatus.isConfigured ? 'success' : 'warning',
    },
    {
      name: 'PostgreSQL Schema & Question Sets',
      detail: dbDetail,
      passed: dbPassed,
      badge: dbBadge,
      variant: dbVariant,
    },
  ];

  const completedCount = DEVELOPMENT_PHASES.filter((p) => p.status === 'completed').length;

  return (
    <div className="d-flex flex-column gap-4">
      <PageHeader
        eyebrow="Diagnostics & Database Verification"
        title="System Status & Implementation Roadmap"
        description="Real-time checks of your local React environment, Supabase credentials, and PostgreSQL schema."
        actions={
          <>
            <button
              type="button"
              className="btn btn-primary fw-semibold"
              onClick={runDbCheck}
              disabled={dbState.loading}
            >
              <i className="bi bi-arrow-clockwise me-2" aria-hidden="true" />
              {dbState.loading ? 'Testing Connection...' : 'Re-test Database'}
            </button>
            <Link to="/" className="btn btn-outline-secondary fw-semibold">
              <i className="bi bi-arrow-left me-2" aria-hidden="true" />
              Back to Home
            </Link>
          </>
        }
      />

      <section className="surface-card overflow-hidden">
        <div className="p-3 p-md-4 border-bottom bg-light-subtle d-flex align-items-center justify-content-between">
          <h2 className="h5 fw-bold mb-0">Live Environment &amp; Database Checks</h2>
          <StatusBadge label="Real Runtime Probes" variant="info" icon="bi-cpu" />
        </div>
        <div className="table-responsive">
          <table className="table table-clean mb-0">
            <thead>
              <tr>
                <th scope="col">Check</th>
                <th scope="col">Observation</th>
                <th scope="col" className="text-end">
                  Status
                </th>
              </tr>
            </thead>
            <tbody>
              {diagnosticChecks.map((check) => (
                <tr key={check.name}>
                  <td className="fw-semibold text-dark">{check.name}</td>
                  <td className="text-secondary">{check.detail}</td>
                  <td className="text-end">
                    <StatusBadge
                      label={check.badge}
                      variant={check.variant}
                      icon={check.passed ? 'bi-check-circle' : 'bi-clock'}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="surface-card overflow-hidden">
        <div className="p-3 p-md-4 border-bottom bg-light-subtle d-flex flex-wrap align-items-center justify-content-between gap-2">
          <div>
            <h2 className="h5 fw-bold mb-0">Security &amp; Deployment Verification</h2>
            <span className="small text-secondary">
              Row Level Security lockdown, answer-key isolation, and live database audit (Staff).
            </span>
          </div>
          {isAuthenticated && isStaff ? (
            <button
              type="button"
              className="btn btn-sm btn-outline-primary fw-semibold"
              onClick={handleRunSecurityAudit}
              disabled={secAudit.loading}
            >
              <i className="bi bi-shield-check me-2" aria-hidden="true" />
              {secAudit.loading ? 'Auditing PostgreSQL...' : 'Run Security Audit'}
            </button>
          ) : (
            <StatusBadge label="Staff Sign-In for Live Audit" variant="neutral" icon="bi-shield-lock" />
          )}
        </div>

        <div className="p-3 p-md-4">
          {secAudit.error ? (
            <div className="alert alert-warning small mb-0">{secAudit.error}</div>
          ) : secAudit.report ? (
            <div className="d-flex flex-column gap-3">
              <div
                className={`alert ${
                  secAudit.report.all_passed ? 'alert-success' : 'alert-danger'
                } py-2 small mb-0`}
              >
                <strong>
                  {secAudit.report.all_passed
                    ? 'All PostgreSQL Security Checks Passed'
                    : 'One or More Security Checks Require Attention'}
                </strong>{' '}
                &middot; Checked at {new Date(secAudit.report.checked_at).toLocaleString()}
              </div>
              <div className="table-responsive border rounded">
                <table className="table table-clean mb-0 small">
                  <thead>
                    <tr>
                      <th>Security Control</th>
                      <th>Verification Detail</th>
                      <th className="text-end">Result</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(secAudit.report.checks || []).map((chk) => (
                      <tr key={chk.key}>
                        <td className="fw-semibold text-dark">{chk.title}</td>
                        <td className="text-secondary">{chk.detail}</td>
                        <td className="text-end">
                          <StatusBadge
                            label={chk.passed ? 'Passed' : 'Failed'}
                            variant={chk.passed ? 'success' : 'danger'}
                            icon={chk.passed ? 'bi-check-circle-fill' : 'bi-x-circle-fill'}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : (
            <div className="small text-secondary mb-0">
              {isAuthenticated && isStaff
                ? 'Click "Run Security Audit" to inspect live PostgreSQL RLS policies, trigger status, and RPC privileges.'
                : 'Sign in as an authorized administrator or teacher to run the live PostgreSQL RLS & privilege audit.'}
            </div>
          )}
        </div>
      </section>

      <section className="surface-card overflow-hidden">
        <div className="p-3 p-md-4 border-bottom bg-light-subtle d-flex align-items-center justify-content-between">
          <h2 className="h5 fw-bold mb-0">12-Phase Development Schedule</h2>
          <span className="small text-secondary fw-semibold">
            Phase {completedCount} of {DEVELOPMENT_PHASES.length} Complete
          </span>
        </div>
        <div className="table-responsive">
          <table className="table table-clean mb-0">
            <thead>
              <tr>
                <th scope="col" style={{ width: '110px' }}>
                  Phase
                </th>
                <th scope="col">Milestone</th>
                <th scope="col" className="text-end">
                  State
                </th>
              </tr>
            </thead>
            <tbody>
              {DEVELOPMENT_PHASES.map((item) => {
                const isDone = item.status === 'completed';
                return (
                  <tr key={item.phase}>
                    <td className="fw-semibold text-primary">Phase {item.phase}</td>
                    <td className="text-dark">{item.title}</td>
                    <td className="text-end">
                      <StatusBadge
                        label={isDone ? 'Completed' : 'Scheduled'}
                        variant={isDone ? 'success' : 'neutral'}
                        icon={isDone ? 'bi-check2-all' : 'bi-hourglass-split'}
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
