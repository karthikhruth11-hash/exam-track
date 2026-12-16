import {
  createInitialSecurityState,
  DEFAULT_MAX_FULLSCREEN_VIOLATIONS,
  DEFAULT_MAX_TAB_VIOLATIONS,
  evaluateSecurityTransition,
  FULLSCREEN_STRIKE_EVENT_TYPES,
  mapServerSecurityState,
  SECURITY_MESSAGES,
  TAB_STRIKE_EVENT_TYPES,
  TAB_SWITCH_COOLDOWN_MS,
  TERMINATION_REASONS,
} from '../utils/examSecurityProtocol.js';

export const DEFAULT_ENTERPRISE_POLICY = {
  maxTabViolations: DEFAULT_MAX_TAB_VIOLATIONS,
  maxFullscreenViolations: DEFAULT_MAX_FULLSCREEN_VIOLATIONS,
  requireFullscreen: true,
  enableDevtoolsGuard: true,
  allowNavigationRestrictions: true,
  allowClipboardRestrictions: true,
  sessionIdleTimeoutMinutes: 15,
  networkGracePeriodSeconds: 120,
  autoSubmitOnViolation: true,
  suspiciousActivityThreshold: 4,
  retentionDays: 180,
};

/**
 * Normalizes backend or admin-configured policy payloads cleanly within safe bounds.
 */
export function normalizeSecurityPolicy(raw = {}) {
  return {
    maxTabViolations: Math.max(1, Math.min(10, Number(raw.max_tab_violations ?? raw.maxTabViolations ?? 2))),
    maxFullscreenViolations: Math.max(
      1,
      Math.min(10, Number(raw.max_fullscreen_violations ?? raw.maxFullscreenViolations ?? 2)),
    ),
    requireFullscreen:
      raw.require_fullscreen !== undefined
        ? Boolean(raw.require_fullscreen)
        : raw.requireFullscreen !== undefined
          ? Boolean(raw.requireFullscreen)
          : true,
    enableDevtoolsGuard:
      raw.enable_devtools_guard !== undefined
        ? Boolean(raw.enable_devtools_guard)
        : raw.enableDevtoolsGuard !== undefined
          ? Boolean(raw.enableDevtoolsGuard)
          : true,
    allowNavigationRestrictions:
      raw.allow_navigation_restrictions !== undefined
        ? Boolean(raw.allow_navigation_restrictions)
        : raw.allowNavigationRestrictions !== undefined
          ? Boolean(raw.allowNavigationRestrictions)
          : true,
    allowClipboardRestrictions:
      raw.allow_clipboard_restrictions !== undefined
        ? Boolean(raw.allow_clipboard_restrictions)
        : raw.allowClipboardRestrictions !== undefined
          ? Boolean(raw.allowClipboardRestrictions)
          : true,
    sessionIdleTimeoutMinutes: Math.max(
      2,
      Math.min(180, Number(raw.session_idle_timeout_minutes ?? raw.sessionIdleTimeoutMinutes ?? 15)),
    ),
    networkGracePeriodSeconds: Math.max(
      15,
      Math.min(900, Number(raw.network_grace_period_seconds ?? raw.networkGracePeriodSeconds ?? 120)),
    ),
    autoSubmitOnViolation:
      raw.auto_submit_on_violation !== undefined
        ? Boolean(raw.auto_submit_on_violation)
        : raw.autoSubmitOnViolation !== undefined
          ? Boolean(raw.autoSubmitOnViolation)
          : true,
    suspiciousActivityThreshold: Math.max(
      1,
      Math.min(25, Number(raw.suspicious_activity_threshold ?? raw.suspiciousActivityThreshold ?? 4)),
    ),
    retentionDays: Math.max(30, Math.min(3650, Number(raw.retention_days ?? raw.retentionDays ?? 180))),
  };
}

/**
 * Evaluates a security event against the configured policy rules deterministically.
 */
export function evaluatePolicyTransition(state, { eventType, nowMs = Date.now(), lastTabStrikeMs = 0, policy = DEFAULT_ENTERPRISE_POLICY } = {}) {
  const mergedState = {
    ...state,
    maxTabViolations: policy.maxTabViolations ?? state?.maxTabViolations ?? DEFAULT_MAX_TAB_VIOLATIONS,
    maxFullscreenViolations:
      policy.maxFullscreenViolations ?? state?.maxFullscreenViolations ?? DEFAULT_MAX_FULLSCREEN_VIOLATIONS,
  };
  const result = evaluateSecurityTransition(mergedState, {
    eventType,
    nowMs,
    lastTabStrikeMs,
  });

  if (result.shouldTerminate && policy.autoSubmitOnViolation === false) {
    return {
      ...result,
      shouldTerminate: false,
      nextState: {
        ...result.nextState,
        isTerminated: false,
        securityStatus: 'final_warning_2',
      },
    };
  }

  return result;
}

export const SecurityPolicyEngine = {
  DEFAULT_ENTERPRISE_POLICY,
  SECURITY_MESSAGES,
  TERMINATION_REASONS,
  TAB_STRIKE_EVENT_TYPES,
  FULLSCREEN_STRIKE_EVENT_TYPES,
  TAB_SWITCH_COOLDOWN_MS,
  createInitialSecurityState,
  mapServerSecurityState,
  normalizeSecurityPolicy,
  evaluatePolicyTransition,
};
