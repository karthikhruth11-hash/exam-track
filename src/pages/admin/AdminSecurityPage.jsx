import { useEffect, useState } from 'react';
import { AdminSecurityAlertsPanel } from '@/components/admin/security/AdminSecurityAlertsPanel';
import { ExamSecurityMonitorPanel } from '@/components/admin/security/ExamSecurityMonitorPanel';
import { PageHeader } from '@/components/common/PageHeader';
import { AdminLayout } from '@/components/layout/AdminLayout';
import { useAuth } from '@/hooks/useAuth';
import { AdminSecurityMonitor, SecurityPolicyEngine } from '@/security';
import { fetchExamSchedules } from '@/services/assignmentService';
import { isMissingSecurityMigrationError } from '@/services/examSecurityService';

/**
 * Dedicated Enterprise Administrator Exam Security Intelligence Dashboard & Policy Engine.
 */
export function AdminSecurityPage() {
  const { role } = useAuth();
  const isAdmin = role === 'super_admin' || role === 'admin';

  const [schedules, setSchedules] = useState([]);
  const [selectedScheduleId, setSelectedScheduleId] = useState('');
  const [policyForm, setPolicyForm] = useState(() => ({
    ...SecurityPolicyEngine.DEFAULT_ENTERPRISE_POLICY,
  }));
  const [policyLoading, setPolicyLoading] = useState(false);
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [runningRetention, setRunningRetention] = useState(false);
  const [feedback, setFeedback] = useState({ type: '', message: '' });

  useEffect(() => {
    let cancelled = false;
    fetchExamSchedules()
      .then((list) => {
        if (cancelled) return;
        setSchedules(list || []);
        if (list?.length > 0) {
          setSelectedScheduleId(list[0].id);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setSchedules([]);
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!selectedScheduleId) return undefined;
    let cancelled = false;
    AdminSecurityMonitor.fetchPolicy(selectedScheduleId)
      .then((pol) => {
        if (cancelled || !pol) return;
        setPolicyForm(SecurityPolicyEngine.normalizeSecurityPolicy(pol));
        setPolicyLoading(false);
      })
      .catch((err) => {
        if (!cancelled) {
          setPolicyLoading(false);
          if (!isMissingSecurityMigrationError(err)) {
            setFeedback({ type: 'danger', message: err.message || 'Unable to load policy.' });
          }
        }
      });

    return () => {
      cancelled = true;
    };
  }, [selectedScheduleId]);

  async function handleSavePolicy(e) {
    e.preventDefault();
    if (!selectedScheduleId || !isAdmin) return;
    setSavingPolicy(true);
    setFeedback({ type: '', message: '' });
    try {
      await AdminSecurityMonitor.savePolicyV2({
        examScheduleId: selectedScheduleId,
        ...policyForm,
      });
      setFeedback({
        type: 'success',
        message: 'Enterprise security policy saved cleanly to PostgreSQL and applied to active monitoring.',
      });
    } catch (err) {
      setFeedback({
        type: 'danger',
        message: err.message || 'Unable to save examination security policy.',
      });
    } finally {
      setSavingPolicy(false);
    }
  }

  async function handleApplyRetention() {
    if (!isAdmin) return;
    setRunningRetention(true);
    setFeedback({ type: '', message: '' });
    try {
      const deleted = await AdminSecurityMonitor.applyRetentionPolicy(selectedScheduleId || null);
      setFeedback({
        type: 'info',
        message: `Security retention policy applied: cleaned up ${deleted} expired security event log(s) older than ${policyForm.retentionDays} days.`,
      });
    } catch (err) {
      setFeedback({
        type: 'danger',
        message: err.message || 'Unable to execute security retention cleanup (requires SQL 016).',
      });
    } finally {
      setRunningRetention(false);
    }
  }

  return (
    <AdminLayout>
      <div className="d-flex flex-column gap-4">
        <PageHeader
          eyebrow="Enterprise Security & Anti-Cheating"
          title="Dynamic Exam Security &amp; Intelligence Center"
          description="Configure anti-cheating policies, respond to real-time alerts, review AI risk classifications, and inspect immutable candidate event timelines."
        />

        {feedback.message ? (
          <div
            className={`alert ${
              feedback.type === 'success'
                ? 'alert-success'
                : feedback.type === 'info'
                  ? 'alert-info'
                  : 'alert-danger'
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

        {/* Centralized Anti-Cheating Policy Engine Card */}
        {schedules.length > 0 ? (
          <section className="surface-card p-4">
            <div className="d-flex flex-column flex-md-row align-items-md-center justify-content-between gap-2 mb-3">
              <div>
                <h2 className="h5 fw-bold mb-1">Anti-Cheating Policy Engine</h2>
                <p className="text-secondary small mb-0">
                  All thresholds are validated and enforced deterministically on the PostgreSQL backend.
                </p>
              </div>
              <select
                className="form-select form-select-sm"
                style={{ maxWidth: '18rem' }}
                value={selectedScheduleId}
                onChange={(e) => {
                  setPolicyLoading(true);
                  setSelectedScheduleId(e.target.value);
                }}
                aria-label="Select examination for security policy"
              >
                {schedules.map((sch) => (
                  <option key={sch.id} value={sch.id}>
                    {sch.title}
                  </option>
                ))}
              </select>
            </div>

            {policyLoading ? (
              <div className="small text-secondary py-2">Loading security policy...</div>
            ) : (
              <form onSubmit={handleSavePolicy} className="row g-3 align-items-end">
                <div className="col-6 col-md-3">
                  <label htmlFor="secMaxTab" className="form-label small fw-semibold">
                    Max Tab Switches
                  </label>
                  <input
                    id="secMaxTab"
                    type="number"
                    min="1"
                    max="10"
                    className="form-control form-control-sm"
                    value={policyForm.maxTabViolations}
                    onChange={(e) =>
                      setPolicyForm((prev) => ({ ...prev, maxTabViolations: Number(e.target.value) }))
                    }
                    disabled={!isAdmin || savingPolicy}
                  />
                  <div className="form-text" style={{ fontSize: '0.72rem' }}>
                    Default: 2 (3rd auto-terminates)
                  </div>
                </div>

                <div className="col-6 col-md-3">
                  <label htmlFor="secMaxFs" className="form-label small fw-semibold">
                    Max Fullscreen Exits
                  </label>
                  <input
                    id="secMaxFs"
                    type="number"
                    min="1"
                    max="10"
                    className="form-control form-control-sm"
                    value={policyForm.maxFullscreenViolations}
                    onChange={(e) =>
                      setPolicyForm((prev) => ({
                        ...prev,
                        maxFullscreenViolations: Number(e.target.value),
                      }))
                    }
                    disabled={!isAdmin || savingPolicy}
                  />
                  <div className="form-text" style={{ fontSize: '0.72rem' }}>
                    Controlled recovery until limit
                  </div>
                </div>

                <div className="col-6 col-md-3">
                  <label htmlFor="secIdleMins" className="form-label small fw-semibold">
                    Session Timeout (Mins)
                  </label>
                  <input
                    id="secIdleMins"
                    type="number"
                    min="2"
                    max="180"
                    className="form-control form-control-sm"
                    value={policyForm.sessionIdleTimeoutMinutes}
                    onChange={(e) =>
                      setPolicyForm((prev) => ({
                        ...prev,
                        sessionIdleTimeoutMinutes: Number(e.target.value),
                      }))
                    }
                    disabled={!isAdmin || savingPolicy}
                  />
                </div>

                <div className="col-6 col-md-3">
                  <label htmlFor="secNetGrace" className="form-label small fw-semibold">
                    Network Grace (Secs)
                  </label>
                  <input
                    id="secNetGrace"
                    type="number"
                    min="15"
                    max="900"
                    className="form-control form-control-sm"
                    value={policyForm.networkGracePeriodSeconds}
                    onChange={(e) =>
                      setPolicyForm((prev) => ({
                        ...prev,
                        networkGracePeriodSeconds: Number(e.target.value),
                      }))
                    }
                    disabled={!isAdmin || savingPolicy}
                  />
                </div>

                <div className="col-6 col-md-3">
                  <label htmlFor="secSuspThresh" className="form-label small fw-semibold">
                    Suspicious Activity Limit
                  </label>
                  <input
                    id="secSuspThresh"
                    type="number"
                    min="1"
                    max="25"
                    className="form-control form-control-sm"
                    value={policyForm.suspiciousActivityThreshold}
                    onChange={(e) =>
                      setPolicyForm((prev) => ({
                        ...prev,
                        suspiciousActivityThreshold: Number(e.target.value),
                      }))
                    }
                    disabled={!isAdmin || savingPolicy}
                  />
                </div>

                <div className="col-6 col-md-3">
                  <label htmlFor="secRetentionDays" className="form-label small fw-semibold">
                    Log Retention (Days)
                  </label>
                  <input
                    id="secRetentionDays"
                    type="number"
                    min="30"
                    max="3650"
                    className="form-control form-control-sm"
                    value={policyForm.retentionDays}
                    onChange={(e) =>
                      setPolicyForm((prev) => ({
                        ...prev,
                        retentionDays: Number(e.target.value),
                      }))
                    }
                    disabled={!isAdmin || savingPolicy}
                  />
                </div>

                <div className="col-12 col-md-6">
                  <div className="d-flex flex-wrap gap-3 small">
                    <div className="form-check form-switch mb-0">
                      <input
                        id="secReqFs"
                        type="checkbox"
                        className="form-check-input"
                        checked={policyForm.requireFullscreen}
                        onChange={(e) =>
                          setPolicyForm((prev) => ({ ...prev, requireFullscreen: e.target.checked }))
                        }
                        disabled={!isAdmin || savingPolicy}
                      />
                      <label htmlFor="secReqFs" className="form-check-label fw-semibold">
                        Fullscreen
                      </label>
                    </div>
                    <div className="form-check form-switch mb-0">
                      <input
                        id="secDevtools"
                        type="checkbox"
                        className="form-check-input"
                        checked={policyForm.enableDevtoolsGuard}
                        onChange={(e) =>
                          setPolicyForm((prev) => ({ ...prev, enableDevtoolsGuard: e.target.checked }))
                        }
                        disabled={!isAdmin || savingPolicy}
                      />
                      <label htmlFor="secDevtools" className="form-check-label fw-semibold">
                        DevTools Guard
                      </label>
                    </div>
                    <div className="form-check form-switch mb-0">
                      <input
                        id="secNavGuard"
                        type="checkbox"
                        className="form-check-input"
                        checked={policyForm.allowNavigationRestrictions}
                        onChange={(e) =>
                          setPolicyForm((prev) => ({
                            ...prev,
                            allowNavigationRestrictions: e.target.checked,
                          }))
                        }
                        disabled={!isAdmin || savingPolicy}
                      />
                      <label htmlFor="secNavGuard" className="form-check-label fw-semibold">
                        Navigation Lock
                      </label>
                    </div>
                    <div className="form-check form-switch mb-0">
                      <input
                        id="secClipGuard"
                        type="checkbox"
                        className="form-check-input"
                        checked={policyForm.allowClipboardRestrictions}
                        onChange={(e) =>
                          setPolicyForm((prev) => ({
                            ...prev,
                            allowClipboardRestrictions: e.target.checked,
                          }))
                        }
                        disabled={!isAdmin || savingPolicy}
                      />
                      <label htmlFor="secClipGuard" className="form-check-label fw-semibold">
                        Clipboard Lock
                      </label>
                    </div>
                    <div className="form-check form-switch mb-0">
                      <input
                        id="secAutoSub"
                        type="checkbox"
                        className="form-check-input"
                        checked={policyForm.autoSubmitOnViolation}
                        onChange={(e) =>
                          setPolicyForm((prev) => ({
                            ...prev,
                            autoSubmitOnViolation: e.target.checked,
                          }))
                        }
                        disabled={!isAdmin || savingPolicy}
                      />
                      <label htmlFor="secAutoSub" className="form-check-label fw-semibold">
                        Auto-Submit Exceeded
                      </label>
                    </div>
                  </div>
                </div>

                <div className="col-12 d-flex flex-wrap justify-content-end gap-2 pt-2 border-top">
                  {isAdmin ? (
                    <>
                      <button
                        type="button"
                        className="btn btn-outline-secondary btn-sm fw-semibold"
                        disabled={runningRetention || savingPolicy}
                        onClick={handleApplyRetention}
                      >
                        {runningRetention ? 'Cleaning...' : 'Apply Log Retention'}
                      </button>
                      <button
                        type="submit"
                        className="btn btn-primary btn-sm fw-semibold px-3"
                        disabled={savingPolicy}
                      >
                        {savingPolicy ? 'Saving...' : 'Save Security Policy'}
                      </button>
                    </>
                  ) : (
                    <span className="text-muted small">Admin role required to edit policy</span>
                  )}
                </div>
              </form>
            )}
          </section>
        ) : null}

        <AdminSecurityAlertsPanel />

        <ExamSecurityMonitorPanel schedules={schedules} />
      </div>
    </AdminLayout>
  );
}
