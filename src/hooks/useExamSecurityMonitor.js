import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AntiTamperingService,
  ExamSecurityEngine,
  NetworkMonitoringService,
  SecurityAuditLogger,
  SecurityPolicyEngine,
  SessionProtectionService,
  TabSwitchDetector,
} from '@/security';
import { submitExamAttempt, syncExamAnswersBatch } from '@/services/examService';
import { isMissingSecurityMigrationError } from '@/services/examSecurityService';
import { PASSIVE_EVENT_THROTTLE_MS, SECURITY_MESSAGES } from '@/utils/examSecurityProtocol';

/**
 * Orchestrates the 10 modular Dynamic Examination Security & Anti-Cheating services
 * safely on top of the active examination attempt.
 */
export function useExamSecurityMonitor({
  attemptId,
  isAttemptActive,
  pendingQueue,
  onSecurityTerminated,
}) {
  const [securityState, setSecurityState] = useState(() =>
    SecurityPolicyEngine.createInitialSecurityState(),
  );
  const [securityReady, setSecurityReady] = useState(false);
  const [backendAvailable, setBackendAvailable] = useState(true);
  const [duplicateTabBlocked, setDuplicateTabBlocked] = useState(false);
  const [sessionRejectedReason, setSessionRejectedReason] = useState('');
  const [browserAdvisory, setBrowserAdvisory] = useState('');
  const [isFullscreenActive, setIsFullscreenActive] = useState(() =>
    typeof document !== 'undefined' ? Boolean(document.fullscreenElement) : false,
  );
  const [fullscreenError, setFullscreenError] = useState('');
  const [actionAlert, setActionAlert] = useState('');
  const [networkGraceSeconds, setNetworkGraceSeconds] = useState(120);

  const [capabilities] = useState(() =>
    SessionProtectionService.inspectDeviceAndBrowserCapabilities(),
  );
  const fullscreenSupported = Boolean(capabilities?.fullscreenSupported);

  const stateRef = useRef(securityState);
  const attemptIdRef = useRef(attemptId);
  const isAttemptActiveRef = useRef(isAttemptActive);
  const pendingQueueRef = useRef(pendingQueue);
  const backendAvailableRef = useRef(backendAvailable);
  const duplicateBlockedRef = useRef(duplicateTabBlocked);
  const clientTokenRef = useRef('');
  const deviceFingerprintRef = useRef('');
  const onTerminatedRef = useRef(onSecurityTerminated);

  const lastTabStrikeMsRef = useRef(0);
  const lastClockOffsetMsRef = useRef(null);
  const suppressBlurUntilRef = useRef(0);
  const hasEnteredFullscreenRef = useRef(false);
  const hadFullscreenExitRef = useRef(false);
  const passiveThrottleMapRef = useRef({});
  const terminatingRef = useRef(false);
  const syncingQueueRef = useRef(false);
  const actionAlertTimerRef = useRef(null);
  const dispatchSecurityEventRef = useRef(null);

  useEffect(() => {
    stateRef.current = securityState;
  }, [securityState]);

  useEffect(() => {
    attemptIdRef.current = attemptId;
  }, [attemptId]);

  useEffect(() => {
    isAttemptActiveRef.current = isAttemptActive;
  }, [isAttemptActive]);

  useEffect(() => {
    pendingQueueRef.current = pendingQueue;
  }, [pendingQueue]);

  useEffect(() => {
    backendAvailableRef.current = backendAvailable;
  }, [backendAvailable]);

  useEffect(() => {
    duplicateBlockedRef.current = duplicateTabBlocked;
  }, [duplicateTabBlocked]);

  useEffect(() => {
    onTerminatedRef.current = onSecurityTerminated;
  }, [onSecurityTerminated]);

  const showTransientAlert = useCallback((msg) => {
    setActionAlert(msg);
    if (actionAlertTimerRef.current) {
      window.clearTimeout(actionAlertTimerRef.current);
    }
    actionAlertTimerRef.current = window.setTimeout(() => {
      setActionAlert('');
    }, 4500);
  }, []);

  const flushQueuedSecurityEvents = useCallback(async (targetAttemptId) => {
    const id = targetAttemptId || attemptIdRef.current;
    if (!id || syncingQueueRef.current || !navigator.onLine) {
      return null;
    }

    const queuedEvents = SecurityAuditLogger.readLocalQueue(id);
    if (queuedEvents.length === 0) {
      return null;
    }

    syncingQueueRef.current = true;
    try {
      const pendingAnswers = ExamSecurityEngine.mapPendingAnswersArray(pendingQueueRef.current);
      if (backendAvailableRef.current) {
        const serverRow = await SecurityAuditLogger.syncBatchEvents({
          attemptId: id,
          events: queuedEvents,
          pendingAnswers,
          clientToken: clientTokenRef.current,
        });
        SecurityAuditLogger.writeLocalQueue(id, []);
        const reconciled = SecurityPolicyEngine.mapServerSecurityState(serverRow, stateRef.current);
        stateRef.current = reconciled;
        SecurityAuditLogger.writeLocalState(id, reconciled);
        setSecurityState(reconciled);

        if (serverRow?.is_terminated) {
          onTerminatedRef.current?.({
            status: 'auto_submitted',
            submitted_at: serverRow.submitted_at || serverRow.terminated_at || new Date().toISOString(),
            is_terminated: true,
            termination_reason: serverRow.termination_reason,
            tab_violation_count: serverRow.tab_violation_count,
            max_tab_violations: serverRow.max_tab_violations,
            fullscreen_violation_count: serverRow.fullscreen_violation_count,
            max_fullscreen_violations: serverRow.max_fullscreen_violations,
            offlinePending: false,
          });
        }
        return serverRow;
      }

      if (stateRef.current.isTerminated) {
        if (pendingAnswers.length > 0) {
          await syncExamAnswersBatch({ attemptId: id, answers: pendingAnswers });
        }
        const receipt = await submitExamAttempt({ attemptId: id, isAutoSubmit: true });
        SecurityAuditLogger.writeLocalQueue(id, []);
        onTerminatedRef.current?.({
          ...receipt,
          is_terminated: true,
          termination_reason: stateRef.current.terminationReason,
          tab_violation_count: stateRef.current.tabViolationCount,
          max_tab_violations: stateRef.current.maxTabViolations,
          fullscreen_violation_count: stateRef.current.fullscreenViolationCount,
          max_fullscreen_violations: stateRef.current.maxFullscreenViolations,
          offlinePending: false,
        });
      }
    } catch (err) {
      if (isMissingSecurityMigrationError(err)) {
        backendAvailableRef.current = false;
        setBackendAvailable(false);
      }
    } finally {
      syncingQueueRef.current = false;
    }
    return null;
  }, []);

  const dispatchSecurityEvent = useCallback(
    async (eventType, details = {}, { isPassive = false } = {}) => {
      const currentAttemptId = attemptIdRef.current;
      if (
        !currentAttemptId ||
        !isAttemptActiveRef.current ||
        stateRef.current.isTerminated ||
        duplicateBlockedRef.current
      ) {
        return;
      }

      const nowMs = Date.now();
      if (isPassive) {
        const lastPassive = passiveThrottleMapRef.current[eventType] || 0;
        if (nowMs - lastPassive < PASSIVE_EVENT_THROTTLE_MS) {
          return;
        }
        passiveThrottleMapRef.current[eventType] = nowMs;
      }

      const result = await ExamSecurityEngine.executeResponse({
        attemptId: currentAttemptId,
        eventType,
        details,
        currentState: stateRef.current,
        lastTabStrikeMs: lastTabStrikeMsRef.current,
        clientToken: clientTokenRef.current,
        pendingAnswers: ExamSecurityEngine.mapPendingAnswersArray(pendingQueueRef.current),
        backendAvailable: backendAvailableRef.current,
        nowMs,
      });

      if (!result.accepted) return;

      if (['tab_switch', 'window_blur', 'visibility_hidden', 'window_minimize'].includes(eventType)) {
        lastTabStrikeMsRef.current = nowMs;
      }

      if (result.backendAvailable !== backendAvailableRef.current) {
        backendAvailableRef.current = result.backendAvailable;
        setBackendAvailable(result.backendAvailable);
      }

      stateRef.current = result.nextState;
      setSecurityState(result.nextState);

      if (result.terminatedReceipt && !terminatingRef.current) {
        terminatingRef.current = true;
        if (document.fullscreenElement && document.exitFullscreen) {
          document.exitFullscreen().catch(() => {});
        }
        onTerminatedRef.current?.(result.terminatedReceipt);
      }
    },
    [],
  );

  useEffect(() => {
    dispatchSecurityEventRef.current = dispatchSecurityEvent;
  }, [dispatchSecurityEvent]);

  // Monitor server clock drift to detect device clock manipulation safely
  const reportServerClockSync = useCallback((serverNowIso) => {
    const check = AntiTamperingService.detectClockManipulation({
      serverNowIso,
      previousOffsetMs: lastClockOffsetMsRef.current,
    });
    lastClockOffsetMsRef.current = check.offsetMs;
    if (check.tampered && attemptIdRef.current && isAttemptActiveRef.current) {
      showTransientAlert('System clock jump detected. Timer remains synchronized with authoritative server time.');
      dispatchSecurityEventRef.current?.(
        'tamper_detected',
        { reason: 'client_clock_drift', jump_ms: check.jumpMs },
        { isPassive: true },
      );
    }
  }, [showTransientAlert]);

  // Initialize session, device capabilities & restore persistent state across refreshes
  useEffect(() => {
    if (!attemptId) return undefined;

    let cancelled = false;
    const token = SessionProtectionService.getOrCreateTabSessionToken(attemptId);
    const deviceFp = SessionProtectionService.buildMinimalDeviceSignature();
    clientTokenRef.current = token;
    deviceFingerprintRef.current = deviceFp;

    const caps = capabilities;

    const cachedLocal = SecurityAuditLogger.readLocalState(attemptId);
    const queuedOffline = SecurityAuditLogger.readLocalQueue(attemptId);

    ExamSecurityEngine.initSession({ attemptId, clientToken: token })
      .then(async (serverRow) => {
        if (cancelled) return;
        setBackendAvailable(true);
        backendAvailableRef.current = true;

        if (caps.warnings.length > 0) {
          setBrowserAdvisory(caps.warnings[0]);
        }

        // Verify device/session exclusivity via Phase 2 session verification RPC (falls back gracefully if pending)
        let activeRow = serverRow;
        try {
          const verifyRes = await SessionProtectionService.verifySessionWithServer({
            attemptId,
            clientToken: token,
            deviceFingerprint: deviceFp,
            browserCapabilities: caps,
          });
          if (!cancelled && verifyRes?.authorized === false) {
            setSessionRejectedReason(
              verifyRes.reason || 'Examination session is already active on another device/browser.',
            );
            setDuplicateTabBlocked(true);
            duplicateBlockedRef.current = true;
            return;
          }
          if (verifyRes?.network_grace_period_seconds) {
            setNetworkGraceSeconds(verifyRes.network_grace_period_seconds);
          }
          if (verifyRes?.state) {
            activeRow = verifyRes.state;
          }
        } catch {
          // Graceful fallback if verify RPC encounters transient failure
        }

        let next = SecurityPolicyEngine.mapServerSecurityState(activeRow, cachedLocal || {});
        stateRef.current = next;
        SecurityAuditLogger.writeLocalState(attemptId, next);
        setSecurityState(next);
        setSecurityReady(true);

        if (caps.automationSuspect && isAttemptActiveRef.current) {
          dispatchSecurityEventRef.current?.(
            'automation_suspect',
            { webdriver: true },
            { isPassive: true },
          );
        }

        if (queuedOffline.length > 0 && navigator.onLine) {
          const synced = await flushQueuedSecurityEvents(attemptId);
          if (synced && !cancelled) {
            next = SecurityPolicyEngine.mapServerSecurityState(synced, next);
          }
        }

        if (next.isTerminated && !cancelled) {
          onTerminatedRef.current?.({
            status: 'auto_submitted',
            submitted_at: next.terminatedAt || activeRow?.submitted_at,
            is_terminated: true,
            termination_reason: next.terminationReason,
            tab_violation_count: next.tabViolationCount,
            max_tab_violations: next.maxTabViolations,
            fullscreen_violation_count: next.fullscreenViolationCount,
            max_fullscreen_violations: next.maxFullscreenViolations,
            offlinePending: false,
          });
        }
      })
      .catch((err) => {
        if (cancelled) return;
        if (isMissingSecurityMigrationError(err)) {
          setBackendAvailable(false);
          backendAvailableRef.current = false;
        }
        const restored = SecurityPolicyEngine.createInitialSecurityState(cachedLocal || {});
        stateRef.current = restored;
        setSecurityState(restored);
        setSecurityReady(true);
        if (restored.isTerminated) {
          onTerminatedRef.current?.({
            status: 'auto_submitted',
            submitted_at: restored.terminatedAt,
            is_terminated: true,
            termination_reason: restored.terminationReason,
            tab_violation_count: restored.tabViolationCount,
            max_tab_violations: restored.maxTabViolations,
            fullscreen_violation_count: restored.fullscreenViolationCount,
            max_fullscreen_violations: restored.maxFullscreenViolations,
            offlinePending: SecurityAuditLogger.readLocalQueue(attemptId).length > 0,
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [attemptId, capabilities, flushQueuedSecurityEvents]);

  // Same-browser duplicate tab protection via BroadcastChannel
  useEffect(() => {
    if (!attemptId || !isAttemptActive) return undefined;
    const token = clientTokenRef.current || SessionProtectionService.getOrCreateTabSessionToken(attemptId);
    clientTokenRef.current = token;

    return SessionProtectionService.attachDuplicateTabMonitor({
      attemptId,
      clientToken: token,
      onDuplicateBlocked: () => {
        setDuplicateTabBlocked(true);
        duplicateBlockedRef.current = true;
        dispatchSecurityEventRef.current?.(
          'duplicate_tab_blocked',
          { reason: 'Same examination opened in a duplicate browser tab.' },
          { isPassive: true },
        );
      },
    });
  }, [attemptId, isAttemptActive]);

  // Periodic server session heartbeat & hijack lock validation
  useEffect(() => {
    if (!attemptId || !isAttemptActive || duplicateTabBlocked || securityState.isTerminated) {
      return undefined;
    }

    const heartbeatId = window.setInterval(() => {
      if (!navigator.onLine || !backendAvailableRef.current) return;
      SessionProtectionService.verifySessionWithServer({
        attemptId,
        clientToken: clientTokenRef.current,
        deviceFingerprint: deviceFingerprintRef.current,
      })
        .then((res) => {
          if (res?.authorized === false) {
            setSessionRejectedReason(res.reason || 'Concurrent session conflict detected.');
            setDuplicateTabBlocked(true);
            duplicateBlockedRef.current = true;
          }
          if (res?.state?.server_now) {
            reportServerClockSync(res.state.server_now);
          }
        })
        .catch(() => {});
    }, 30000);

    return () => window.clearInterval(heartbeatId);
  }, [attemptId, isAttemptActive, duplicateTabBlocked, securityState.isTerminated, reportServerClockSync]);

  // Network disconnect/reconnect telemetry (non-punitive recovery + automatic event queue sync)
  useEffect(() => {
    if (!attemptId) return undefined;
    return NetworkMonitoringService.attach({
      gracePeriodSeconds: networkGraceSeconds,
      onDisconnect: ({ occurredAtIso }) => {
        if (!isAttemptActiveRef.current || stateRef.current.isTerminated) return;
        SecurityAuditLogger.enqueueEvent(attemptId, {
          event_type: 'network_disconnected',
          event_key: SecurityAuditLogger.createEventKey('net_off'),
          details: { occurred_at: occurredAtIso },
          occurred_at: occurredAtIso,
        });
      },
      onReconnect: ({ outageSeconds, withinGracePeriod, reconnectedAtIso }) => {
        if (isAttemptActiveRef.current && !stateRef.current.isTerminated) {
          SecurityAuditLogger.enqueueEvent(attemptId, {
            event_type: 'network_reconnected',
            event_key: SecurityAuditLogger.createEventKey('net_on'),
            details: { outage_seconds: outageSeconds, within_grace_period: withinGracePeriod },
            occurred_at: reconnectedAtIso,
          });
        }
        flushQueuedSecurityEvents(attemptId);
      },
    });
  }, [attemptId, networkGraceSeconds, flushQueuedSecurityEvents]);

  // Request or re-enter fullscreen cleanly within user gesture
  const requestEnterFullscreen = useCallback(async () => {
    setFullscreenError('');
    if (!fullscreenSupported) return false;
    try {
      suppressBlurUntilRef.current = Date.now() + 800;
      await document.documentElement.requestFullscreen();
      hasEnteredFullscreenRef.current = true;
      setIsFullscreenActive(true);
      if (hadFullscreenExitRef.current) {
        hadFullscreenExitRef.current = false;
        dispatchSecurityEvent('fullscreen_restored', {}, { isPassive: true });
      }
      return true;
    } catch {
      setFullscreenError(
        'Browser blocked automatic fullscreen entry. Click "Enter Fullscreen & Resume Exam" below to continue.',
      );
      return false;
    }
  }, [fullscreenSupported, dispatchSecurityEvent]);

  // Monitor fullscreen exits cleanly without double-counting as focus blur
  useEffect(() => {
    if (!isAttemptActive || !attemptId) return undefined;

    const onFullscreenChange = () => {
      const nowFull = Boolean(document.fullscreenElement);
      setIsFullscreenActive(nowFull);
      suppressBlurUntilRef.current = Date.now() + 700;

      if (nowFull) {
        hasEnteredFullscreenRef.current = true;
        setFullscreenError('');
      } else if (
        hasEnteredFullscreenRef.current &&
        stateRef.current.requireFullscreen &&
        isAttemptActiveRef.current &&
        !stateRef.current.isTerminated &&
        !duplicateBlockedRef.current
      ) {
        hadFullscreenExitRef.current = true;
        dispatchSecurityEvent('fullscreen_exit', {
          exit_count: stateRef.current.fullscreenViolationCount + 1,
        });
      }
    };

    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, [attemptId, isAttemptActive, dispatchSecurityEvent]);

  // Attach TabSwitchDetector + AntiTamperingService while attempt is active
  useEffect(() => {
    if (!attemptId || !isAttemptActive || securityState.isTerminated || duplicateTabBlocked) {
      return undefined;
    }

    const detachTabs = TabSwitchDetector.attach({
      suppressBlurUntilRef,
      onTabStrike: (eventType, details) => dispatchSecurityEvent(eventType, details),
    });

    const detachGuards = AntiTamperingService.attachGuards({
      enableDevtoolsGuard: securityState.enableDevtoolsGuard,
      suppressBlurUntilRef,
      onBlockedAction: (eventType, message, details = {}) => {
        showTransientAlert(message);
        dispatchSecurityEvent(eventType, details, { isPassive: true });
      },
      onTamperEvent: (eventType, message, details = {}) => {
        showTransientAlert(message);
        dispatchSecurityEvent(eventType, details, { isPassive: true });
      },
    });

    return () => {
      if (actionAlertTimerRef.current) {
        window.clearTimeout(actionAlertTimerRef.current);
      }
      detachTabs();
      detachGuards();
    };
  }, [
    attemptId,
    isAttemptActive,
    securityState.isTerminated,
    securityState.enableDevtoolsGuard,
    duplicateTabBlocked,
    dispatchSecurityEvent,
    showTransientAlert,
  ]);

  const markAttemptFinishedCleanly = useCallback(async (targetAttemptId) => {
    const id = targetAttemptId || attemptIdRef.current;
    if (!id) return;
    if (document.fullscreenElement && document.exitFullscreen) {
      document.exitFullscreen().catch(() => {});
    }
    SecurityAuditLogger.writeLocalQueue(id, []);
    setSecurityState((prev) => {
      const next = { ...prev, securityStatus: prev.isTerminated ? 'terminated' : 'completed_clean' };
      SecurityAuditLogger.writeLocalState(id, next);
      return next;
    });
  }, []);

  const needsFullscreenGate = Boolean(
    securityReady &&
      isAttemptActive &&
      fullscreenSupported &&
      securityState.requireFullscreen &&
      !isFullscreenActive &&
      !securityState.isTerminated &&
      !duplicateTabBlocked,
  );

  return {
    securityState,
    securityReady,
    backendAvailable,
    duplicateTabBlocked,
    sessionRejectedReason,
    browserAdvisory,
    fullscreenSupported,
    isFullscreenActive,
    needsFullscreenGate,
    fullscreenError,
    actionAlert,
    dismissWarningBanner: () => setSecurityState((prev) => ({ ...prev, bannerMessage: '' })),
    clearActionAlert: () => setActionAlert(''),
    clearBrowserAdvisory: () => setBrowserAdvisory(''),
    requestEnterFullscreen,
    markAttemptFinishedCleanly,
    reportServerClockSync,
    recordTamperAttempt: (details) =>
      dispatchSecurityEvent('tamper_detected', details, { isPassive: true }),
    dismissTabAlertMessage: SECURITY_MESSAGES.TERMINATED,
  };
}
