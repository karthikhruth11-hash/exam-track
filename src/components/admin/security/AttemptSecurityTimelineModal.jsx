import { useState } from 'react';
import { StatusBadge } from '@/components/common/StatusBadge';
import { AIActivityAnalyzer } from '@/security';
import { analyzeAttemptBehaviorOnServer } from '@/services/examSecurityService';
import { formatSecurityEventLabel } from '@/utils/examSecurityProtocol';

const RISK_BADGE = {
  CRITICAL: { label: 'CRITICAL RISK', variant: 'danger' },
  HIGH: { label: 'HIGH RISK', variant: 'danger' },
  MEDIUM: { label: 'MEDIUM RISK', variant: 'warning' },
  LOW: { label: 'LOW RISK', variant: 'success' },
};

/**
 * Modal inspecting full chronological security events and AI advisory risk assessment for an attempt.
 */
export function AttemptSecurityTimelineModal({
  candidateRow,
  events,
  loading,
  error,
  onRiskUpdated,
  onClose,
}) {
  const [analyzing, setAnalyzing] = useState(false);
  const [analysisResult, setAnalysisResult] = useState(null);
  const [analysisError, setAnalysisError] = useState('');

  if (!candidateRow) return null;

  const activeRiskLevel =
    analysisResult?.riskLevel || candidateRow.ai_risk_level || (candidateRow.is_terminated ? 'CRITICAL' : 'LOW');
  const activeRiskScore = analysisResult?.riskScore ?? candidateRow.ai_risk_score ?? 0;
  const activeSummary = analysisResult?.summary || candidateRow.ai_risk_summary || '';
  const riskBadge = RISK_BADGE[activeRiskLevel] || RISK_BADGE.LOW;

  async function handleRunAiAnalysis() {
    setAnalyzing(true);
    setAnalysisError('');
    try {
      const serverRes = await analyzeAttemptBehaviorOnServer({
        attemptId: candidateRow.attempt_id,
        includeAiNarrative: true,
      });
      setAnalysisResult(serverRes);
      onRiskUpdated?.();
    } catch {
      const localRes = AIActivityAnalyzer.classifyLocally({
        session: candidateRow,
        events,
      });
      setAnalysisResult(localRes);
    } finally {
      setAnalyzing(false);
    }
  }

  return (
    <div
      className="modal d-block"
      tabIndex="-1"
      style={{ backgroundColor: 'rgba(15, 23, 42, 0.55)' }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="securityTimelineModalTitle"
    >
      <div className="modal-dialog modal-lg modal-dialog-scrollable modal-dialog-centered">
        <div className="modal-content border-0 shadow-lg">
          <div className="modal-header">
            <div>
              <h2 id="securityTimelineModalTitle" className="modal-title h5 fw-bold mb-0">
                Security Event Timeline &mdash; {candidateRow.full_name} ({candidateRow.roll_number})
              </h2>
              <div className="text-secondary small mt-1">
                {candidateRow.exam_title} &middot; {candidateRow.quiz_set_title}
              </div>
            </div>
            <button type="button" className="btn-close" aria-label="Close" onClick={onClose} />
          </div>

          <div className="modal-body">
            <div className="row g-2 mb-3 small">
              <div className="col-sm-4">
                <div className="border rounded-3 p-2 bg-light-subtle">
                  <div className="text-secondary">Tab-Switching Strikes</div>
                  <div className="fw-bold text-dark fs-6">
                    {candidateRow.tab_violation_count} / {candidateRow.max_tab_violations}
                  </div>
                </div>
              </div>
              <div className="col-sm-4">
                <div className="border rounded-3 p-2 bg-light-subtle">
                  <div className="text-secondary">Fullscreen Exits</div>
                  <div className="fw-bold text-dark fs-6">
                    {candidateRow.fullscreen_violation_count} / {candidateRow.max_fullscreen_violations}
                  </div>
                </div>
              </div>
              <div className="col-sm-4">
                <div className="border rounded-3 p-2 bg-light-subtle">
                  <div className="text-secondary">Security Outcome</div>
                  <div className="fw-bold text-dark">
                    {candidateRow.is_terminated ? (
                      <span className="text-danger">Terminated</span>
                    ) : (
                      <span>{candidateRow.security_status}</span>
                    )}
                  </div>
                </div>
              </div>
            </div>

            {candidateRow.termination_reason ? (
              <div className="alert alert-danger small py-2 mb-3">
                <strong>Termination Reason:</strong> {candidateRow.termination_reason}
                {candidateRow.terminated_at
                  ? ` (${new Date(candidateRow.terminated_at).toLocaleString()})`
                  : ''}
              </div>
            ) : null}

            {/* AI Advisory Behavioral Risk Box */}
            <div className="border rounded-3 p-3 mb-3 bg-light-subtle small">
              <div className="d-flex flex-wrap align-items-center justify-content-between gap-2 mb-2">
                <div className="d-flex align-items-center gap-2">
                  <span className="fw-bold text-dark">AI Behavioral Risk Assessment:</span>
                  <StatusBadge label={riskBadge.label} variant={riskBadge.variant} />
                  <span className="text-secondary">Score: {activeRiskScore}/100</span>
                </div>
                <button
                  type="button"
                  className="btn btn-sm btn-outline-primary fw-semibold"
                  onClick={handleRunAiAnalysis}
                  disabled={analyzing || loading}
                >
                  <i className="bi bi-stars me-1" aria-hidden="true" />
                  {analyzing ? 'Analyzing Pattern...' : 'Analyze Pattern (AI)'}
                </button>
              </div>
              {activeSummary ? (
                <div className="text-dark mb-1">{activeSummary}</div>
              ) : (
                <div className="text-secondary mb-1">
                  Click &ldquo;Analyze Pattern (AI)&rdquo; to generate an advisory risk summary from
                  this attempt&rsquo;s security timeline.
                </div>
              )}
              <div className="text-muted" style={{ fontSize: '0.73rem' }}>
                Advisory support for administrators only &mdash; deterministic threshold rules govern
                warnings and auto-termination.
              </div>
              {analysisError ? <div className="text-danger mt-1">{analysisError}</div> : null}
            </div>

            {error ? <div className="alert alert-danger small">{error}</div> : null}

            {loading ? (
              <div className="p-4 text-center text-secondary small">Loading security event logs...</div>
            ) : events.length === 0 ? (
              <div className="p-4 text-center text-secondary small">
                No security events recorded for this examination attempt yet.
              </div>
            ) : (
              <div className="table-responsive">
                <table className="table table-sm table-clean mb-0 small">
                  <thead>
                    <tr>
                      <th>Timestamp</th>
                      <th>Event</th>
                      <th>Classification</th>
                      <th>Details</th>
                    </tr>
                  </thead>
                  <tbody>
                    {events.map((ev) => {
                      let badgeVariant = 'neutral';
                      let badgeText = 'Audit Log';
                      if (ev.event_type === 'exam_terminated') {
                        badgeVariant = 'danger';
                        badgeText = 'Auto-Terminated';
                      } else if (ev.counts_as_tab_strike) {
                        badgeVariant = ev.warning_number >= 2 ? 'danger' : 'warning';
                        badgeText = `Tab Strike #${ev.warning_number}`;
                      } else if (ev.counts_as_fullscreen_strike) {
                        badgeVariant = ev.warning_number >= 2 ? 'danger' : 'warning';
                        badgeText = `Fullscreen Exit #${ev.warning_number}`;
                      } else if (
                        ['restricted_shortcut', 'clipboard_attempt', 'context_menu_attempt', 'devtools_suspect'].includes(
                          ev.event_type,
                        )
                      ) {
                        badgeVariant = 'info';
                        badgeText = 'Blocked Action';
                      }

                      return (
                        <tr key={ev.event_id}>
                          <td className="text-nowrap text-secondary">
                            {new Date(ev.occurred_at).toLocaleString()}
                          </td>
                          <td className="fw-semibold text-dark">
                            {formatSecurityEventLabel(ev.event_type)}
                          </td>
                          <td>
                            <StatusBadge label={badgeText} variant={badgeVariant} />
                          </td>
                          <td className="text-secondary">
                            {ev.details && Object.keys(ev.details).length > 0
                              ? Object.entries(ev.details)
                                  .map(([k, v]) => `${k}: ${String(v)}`)
                                  .join(' · ')
                              : '—'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="modal-footer">
            <button type="button" className="btn btn-outline-secondary fw-semibold" onClick={onClose}>
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
