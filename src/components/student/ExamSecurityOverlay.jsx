import { Link } from 'react-router-dom';
import { StatusBadge } from '@/components/common/StatusBadge';
import { SECURITY_MESSAGES } from '@/utils/examSecurityProtocol';

/**
 * Compact header/page security telemetry strip & warning alert bar during active examination.
 */
export function ExamSecurityAlertBar({
  securityState,
  actionAlert,
  browserAdvisory,
  backendAvailable,
  onClearActionAlert,
  onClearBrowserAdvisory,
  onDismissWarning,
}) {
  if (!securityState) return null;

  const {
    tabViolationCount = 0,
    maxTabViolations = 2,
    fullscreenViolationCount = 0,
    maxFullscreenViolations = 2,
    requireFullscreen = true,
    bannerType,
    bannerMessage,
  } = securityState;

  return (
    <div className="d-flex flex-column gap-2 mb-3">
      {/* Live Proctoring Status Strip */}
      <div className="bg-white border rounded-3 px-3 py-2 d-flex flex-wrap align-items-center justify-content-between gap-2 small">
        <div className="d-flex flex-wrap align-items-center gap-2">
          <StatusBadge label="Dynamic Exam Security Active" variant="info" icon="bi-shield-lock-fill" />
          <span className="text-secondary">
            Tab Switching Warnings:{' '}
            <strong className={tabViolationCount > 0 ? 'text-danger' : 'text-dark'}>
              {tabViolationCount} / {maxTabViolations}
            </strong>
          </span>
          {requireFullscreen ? (
            <span className="text-secondary border-start ps-2">
              Fullscreen Exits:{' '}
              <strong className={fullscreenViolationCount > 0 ? 'text-danger' : 'text-dark'}>
                {fullscreenViolationCount} / {maxFullscreenViolations}
              </strong>
            </span>
          ) : null}
        </div>
        {!backendAvailable ? (
          <span className="text-warning-emphasis" style={{ fontSize: '0.78rem' }}>
            Local security mode (run SQL 015 for PostgreSQL audit logging)
          </span>
        ) : (
          <span className="text-muted" style={{ fontSize: '0.78rem' }}>
            3rd violation triggers automatic submission
          </span>
        )}
      </div>

      {/* Progressive 3-Stage Tab/Fullscreen Warning Banner */}
      {bannerMessage ? (
        <div
          className={`alert ${
            bannerType === 'danger' ? 'alert-danger' : 'alert-warning'
          } d-flex align-items-center justify-content-between gap-2 mb-0 py-2 px-3`}
          role="alert"
        >
          <div className="d-flex align-items-center gap-2 fw-semibold small">
            <i
              className={`bi ${
                bannerType === 'danger' ? 'bi-exclamation-octagon-fill' : 'bi-exclamation-triangle-fill'
              }`}
              aria-hidden="true"
            />
            <span>{bannerMessage}</span>
          </div>
          {onDismissWarning ? (
            <button
              type="button"
              className="btn-close btn-sm"
              aria-label="Dismiss security alert"
              onClick={onDismissWarning}
            />
          ) : null}
        </div>
      ) : null}

      {/* Transient Restricted Action Feedback */}
      {actionAlert ? (
        <div
          className="alert alert-secondary d-flex align-items-center justify-content-between gap-2 mb-0 py-2 px-3 small"
          role="status"
        >
          <div>
            <i className="bi bi-shield-exclamation me-2 text-warning-emphasis" aria-hidden="true" />
            {actionAlert}
          </div>
          {onClearActionAlert ? (
            <button
              type="button"
              className="btn-close btn-sm"
              aria-label="Dismiss action notice"
              onClick={onClearActionAlert}
            />
          ) : null}
        </div>
      ) : null}

      {/* Browser / Connection Capability Advisory */}
      {browserAdvisory ? (
        <div
          className="alert alert-info d-flex align-items-center justify-content-between gap-2 mb-0 py-2 px-3 small"
          role="status"
        >
          <div>
            <i className="bi bi-info-circle me-2" aria-hidden="true" />
            {browserAdvisory}
          </div>
          {onClearBrowserAdvisory ? (
            <button
              type="button"
              className="btn-close btn-sm"
              aria-label="Dismiss browser advisory"
              onClick={onClearBrowserAdvisory}
            />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Fullscreen Entry / Recovery Gate Overlay enforcing controlled fullscreen recovery.
 */
export function FullscreenRecoveryModal({
  securityState,
  fullscreenError,
  onEnterFullscreen,
}) {
  const isExitRecovery = (securityState?.fullscreenViolationCount || 0) > 0;
  const fsCount = securityState?.fullscreenViolationCount || 0;
  const maxFs = securityState?.maxFullscreenViolations || 2;

  return (
    <div
      className="position-fixed top-0 start-0 w-100 h-100 d-flex align-items-center justify-content-center p-4"
      style={{ backgroundColor: 'rgba(15, 23, 42, 0.88)', zIndex: 1080 }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="fullscreenGateTitle"
    >
      <div className="surface-card p-4 p-md-5 text-center" style={{ maxWidth: '34rem', width: '100%' }}>
        <div className={`icon-tile mx-auto mb-3 ${isExitRecovery ? 'icon-tile-amber' : 'icon-tile-blue'}`}>
          <i className={`bi ${isExitRecovery ? 'bi-fullscreen-exit' : 'bi-arrows-fullscreen'}`} aria-hidden="true" />
        </div>
        <h2 id="fullscreenGateTitle" className="h4 fw-bold text-dark mb-2">
          {isExitRecovery
            ? `Fullscreen Exited (${fsCount}/${maxFs} Allowed)`
            : 'Fullscreen Examination Mode Required'}
        </h2>
        <p className="text-secondary small mb-3">
          {isExitRecovery
            ? `Fullscreen mode was exited. Re-enter fullscreen immediately to resume your examination safely. Exceeding ${maxFs} fullscreen exits will automatically terminate and submit your examination.`
            : `This examination operates under dynamic security monitoring. Up to ${securityState?.maxTabViolations || 2} tab-switching warnings are allowed; a 3rd violation automatically terminates and submits the exam.`}
        </p>

        {fullscreenError ? (
          <div className="alert alert-warning small text-start py-2 mb-3">{fullscreenError}</div>
        ) : null}

        <button
          type="button"
          className="btn btn-primary fw-semibold px-4 py-2"
          onClick={onEnterFullscreen}
        >
          <i className="bi bi-arrows-fullscreen me-2" aria-hidden="true" />
          {isExitRecovery ? 'Re-enter Fullscreen & Resume Exam' : 'Enter Fullscreen & Start Exam'}
        </button>
      </div>
    </div>
  );
}

/**
 * Prevents duplicate concurrent browser tab access for the same attempt.
 */
export function DuplicateExamTabCard({ examTitle, reason }) {
  return (
    <div className="min-vh-100 d-flex align-items-center justify-content-center p-4 bg-light">
      <section className="surface-card p-4 p-md-5 text-center" style={{ maxWidth: '34rem', width: '100%' }}>
        <div className="icon-tile icon-tile-amber mx-auto mb-3">
          <i className="bi bi-window-stack" aria-hidden="true" />
        </div>
        <h1 className="h4 fw-bold mb-2">
          {reason ? 'Concurrent Session Rejected' : 'Duplicate Examination Session Blocked'}
        </h1>
        <p className="text-secondary small mb-3">
          {reason ||
            `${
              examTitle ? `Your attempt for "${examTitle}" is ` : 'This examination attempt is '
            }already active in another browser tab or window. Continue inside the original tab to avoid security violations.`}
        </p>
        <Link to="/student" className="btn btn-primary fw-semibold px-4">
          Return to Student Dashboard
        </Link>
      </section>
    </div>
  );
}

/**
 * Locked Examination Termination Receipt displayed immediately upon automatic termination.
 */
export function ExamTerminatedReceiptCard({
  payload,
  terminationReceipt,
}) {
  const reason =
    terminationReceipt?.termination_reason || 'Exceeded Maximum Tab-Switching Violations';

  return (
    <div className="min-vh-100 d-flex align-items-center justify-content-center p-4 bg-light">
      <section className="surface-card p-4 p-md-5" style={{ maxWidth: '40rem', width: '100%' }}>
        <div className="d-flex align-items-center gap-3 mb-4">
          <div className="icon-tile icon-tile-amber bg-danger-subtle text-danger">
            <i className="bi bi-shield-x" aria-hidden="true" />
          </div>
          <div>
            <h1 className="h4 fw-bold text-danger mb-1">Examination Terminated</h1>
            <p className="text-secondary small mb-0">{payload?.exam_title || 'Online Examination'}</p>
          </div>
        </div>

        <div className="alert alert-danger fw-semibold small mb-4" role="alert">
          <i className="bi bi-exclamation-octagon-fill me-2" aria-hidden="true" />
          {SECURITY_MESSAGES.TERMINATED}
        </div>

        <div className="bg-light-subtle border rounded-3 p-3 mb-4 small">
          <dl className="row mb-0 g-2">
            {payload ? (
              <>
                <dt className="col-sm-5 text-secondary">Student</dt>
                <dd className="col-sm-7 fw-semibold mb-0">
                  {payload.student_name} ({payload.roll_number})
                </dd>

                <dt className="col-sm-5 text-secondary">Assigned Paper</dt>
                <dd className="col-sm-7 fw-semibold mb-0">{payload.quiz_set_title}</dd>
              </>
            ) : null}

            <dt className="col-sm-5 text-secondary">Termination Reason</dt>
            <dd className="col-sm-7 fw-semibold text-danger mb-0">{reason}</dd>

            <dt className="col-sm-5 text-secondary">Tab-Switch Violations</dt>
            <dd className="col-sm-7 fw-semibold mb-0">
              {terminationReceipt?.tab_violation_count ?? 0} /{' '}
              {terminationReceipt?.max_tab_violations ?? 2} allowed
            </dd>

            <dt className="col-sm-5 text-secondary">Fullscreen Exits</dt>
            <dd className="col-sm-7 fw-semibold mb-0">
              {terminationReceipt?.fullscreen_violation_count ?? 0} /{' '}
              {terminationReceipt?.max_fullscreen_violations ?? 2} allowed
            </dd>

            <dt className="col-sm-5 text-secondary">Auto-Submitted At</dt>
            <dd className="col-sm-7 fw-semibold mb-0">
              {terminationReceipt?.submitted_at
                ? new Date(terminationReceipt.submitted_at).toLocaleString()
                : new Date().toLocaleString()}
            </dd>
          </dl>
        </div>

        {terminationReceipt?.offlinePending ? (
          <div className="alert alert-warning small mb-4">
            <i className="bi bi-wifi-off me-2" aria-hidden="true" />
            You are currently offline. Your final saved answers and termination lock are queued and
            will finish synchronizing automatically as soon as your network reconnects.
          </div>
        ) : (
          <div className="alert alert-info small mb-4">
            <i className="bi bi-lock-fill me-2" aria-hidden="true" />
            All saved answers prior to termination have been automatically submitted and locked for
            evaluation. Results remain hidden until published by your instructor.
          </div>
        )}

        <Link to="/student" className="btn btn-primary fw-semibold px-4">
          <i className="bi bi-arrow-left me-2" aria-hidden="true" />
          Return to Student Dashboard
        </Link>
      </section>
    </div>
  );
}
