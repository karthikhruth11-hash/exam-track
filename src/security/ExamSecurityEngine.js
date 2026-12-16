import { submitExamAttempt, syncExamAnswersBatch } from '@/services/examService';
import { initExamSecuritySession, isMissingSecurityMigrationError } from '@/services/examSecurityService';
import { SecurityAuditLogger } from '@/security/SecurityAuditLogger';
import { SecurityPolicyEngine } from '@/security/SecurityPolicyEngine';

export function mapPendingAnswersArray(pendingQueueSnapshot) {
  return Object.entries(pendingQueueSnapshot || {}).map(([questionId, entry]) => ({
    question_id: questionId,
    selected_option: entry?.selected_option || null,
    is_marked_for_review: Boolean(entry?.is_marked_for_review),
  }));
}

/**
 * Centralized 8-step Automatic Security Response Engine:
 *   1. Detect -> 2. Validate -> 3. Enqueue/Send to Backend -> 4. Update Security Record ->
 *   5. Evaluate Policy -> 6. Trigger Warning / Restriction -> 7. Sync State -> 8. Lock & Auto-Submit on Limit Exceeded
 */
export async function executeSecurityResponsePipeline({
  attemptId,
  eventType,
  details = {},
  currentState,
  lastTabStrikeMs = 0,
  clientToken = '',
  pendingAnswers = [],
  backendAvailable = true,
  nowMs = Date.now(),
} = {}) {
  // Step 2 & 5: Validate against policy & cooldowns cleanly
  const transition = SecurityPolicyEngine.evaluatePolicyTransition(currentState, {
    eventType,
    nowMs,
    lastTabStrikeMs,
  });

  if (!transition.accepted) {
    return {
      accepted: false,
      ignoredReason: transition.ignoredReason,
      nextState: transition.nextState,
      terminatedReceipt: null,
      backendAvailable,
    };
  }

  const nextLocalState = transition.nextState;
  SecurityAuditLogger.writeLocalState(attemptId, nextLocalState);

  const eventEntry = {
    event_type: eventType,
    event_key: SecurityAuditLogger.createEventKey(eventType),
    details,
    occurred_at: new Date(nowMs).toISOString(),
  };

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    SecurityAuditLogger.enqueueEvent(attemptId, eventEntry);
    return {
      accepted: true,
      nextState: nextLocalState,
      backendAvailable,
      terminatedReceipt: transition.shouldTerminate
        ? {
            status: 'auto_submitted',
            submitted_at: nextLocalState.terminatedAt,
            is_terminated: true,
            termination_reason: transition.terminationReason,
            tab_violation_count: nextLocalState.tabViolationCount,
            max_tab_violations: nextLocalState.maxTabViolations,
            fullscreen_violation_count: nextLocalState.fullscreenViolationCount,
            max_fullscreen_violations: nextLocalState.maxFullscreenViolations,
            offlinePending: true,
          }
        : null,
    };
  }

  // Step 3, 4, 7: Synchronize deterministically with PostgreSQL backend
  if (backendAvailable) {
    try {
      const serverRow = await SecurityAuditLogger.sendSingleEvent({
        attemptId,
        eventType: eventEntry.event_type,
        eventKey: eventEntry.event_key,
        details: eventEntry.details,
        clientToken,
        pendingAnswers: transition.shouldTerminate ? pendingAnswers : [],
      });

      const reconciled = SecurityPolicyEngine.mapServerSecurityState(serverRow, nextLocalState);
      SecurityAuditLogger.writeLocalState(attemptId, reconciled);

      return {
        accepted: true,
        nextState: reconciled,
        backendAvailable: true,
        terminatedReceipt: serverRow?.is_terminated
          ? {
              status: 'auto_submitted',
              submitted_at: serverRow.submitted_at || serverRow.terminated_at,
              is_terminated: true,
              termination_reason: serverRow.termination_reason,
              tab_violation_count: serverRow.tab_violation_count,
              max_tab_violations: serverRow.max_tab_violations,
              fullscreen_violation_count: serverRow.fullscreen_violation_count,
              max_fullscreen_violations: serverRow.max_fullscreen_violations,
              offlinePending: false,
            }
          : null,
      };
    } catch (err) {
      if (!isMissingSecurityMigrationError(err)) {
        SecurityAuditLogger.enqueueEvent(attemptId, eventEntry);
        return {
          accepted: true,
          nextState: nextLocalState,
          backendAvailable: true,
          terminatedReceipt: transition.shouldTerminate
            ? {
                status: 'auto_submitted',
                submitted_at: nextLocalState.terminatedAt,
                is_terminated: true,
                termination_reason: transition.terminationReason,
                tab_violation_count: nextLocalState.tabViolationCount,
                max_tab_violations: nextLocalState.maxTabViolations,
                fullscreen_violation_count: nextLocalState.fullscreenViolationCount,
                max_fullscreen_violations: nextLocalState.maxFullscreenViolations,
                offlinePending: true,
              }
            : null,
        };
      }
      backendAvailable = false;
    }
  }

  // Fallback when SQL migration 015/016 is pending: still enforce existing submission workflow atomically
  if (transition.shouldTerminate) {
    try {
      if (pendingAnswers.length > 0) {
        await syncExamAnswersBatch({ attemptId, answers: pendingAnswers });
      }
      const receipt = await submitExamAttempt({ attemptId, isAutoSubmit: true });
      return {
        accepted: true,
        nextState: nextLocalState,
        backendAvailable: false,
        terminatedReceipt: {
          ...receipt,
          is_terminated: true,
          termination_reason: transition.terminationReason,
          tab_violation_count: nextLocalState.tabViolationCount,
          max_tab_violations: nextLocalState.maxTabViolations,
          fullscreen_violation_count: nextLocalState.fullscreenViolationCount,
          max_fullscreen_violations: nextLocalState.maxFullscreenViolations,
          offlinePending: false,
        },
      };
    } catch {
      return {
        accepted: true,
        nextState: nextLocalState,
        backendAvailable: false,
        terminatedReceipt: {
          status: 'auto_submitted',
          submitted_at: nextLocalState.terminatedAt,
          is_terminated: true,
          termination_reason: transition.terminationReason,
          tab_violation_count: nextLocalState.tabViolationCount,
          max_tab_violations: nextLocalState.maxTabViolations,
          fullscreen_violation_count: nextLocalState.fullscreenViolationCount,
          max_fullscreen_violations: nextLocalState.maxFullscreenViolations,
          offlinePending: true,
        },
      };
    }
  }

  return {
    accepted: true,
    nextState: nextLocalState,
    backendAvailable,
    terminatedReceipt: null,
  };
}

export const ExamSecurityEngine = {
  initSession: initExamSecuritySession,
  executeResponse: executeSecurityResponsePipeline,
  mapPendingAnswersArray,
};
