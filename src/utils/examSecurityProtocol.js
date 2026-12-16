/**
 * Pure Dynamic Examination Security & Anti-Cheating Protocol Engine.
 * Handles 3-stage tab-switching strikes, configurable fullscreen limits,
 * burst event deduplication, restricted shortcut classification, and
 * offline state transitions independently of React/DOM APIs.
 */

export const DEFAULT_MAX_TAB_VIOLATIONS = 2;
export const DEFAULT_MAX_FULLSCREEN_VIOLATIONS = 2;
export const TAB_SWITCH_COOLDOWN_MS = 1500;
export const PASSIVE_EVENT_THROTTLE_MS = 4000;

export const TERMINATION_REASONS = {
  TAB_SWITCH: 'Exceeded Maximum Tab-Switching Violations',
  FULLSCREEN_EXIT: 'Exceeded Maximum Fullscreen Exit Violations',
};

export const TAB_STRIKE_EVENT_TYPES = new Set([
  'tab_switch',
  'window_blur',
  'visibility_hidden',
  'window_minimize',
]);

export const FULLSCREEN_STRIKE_EVENT_TYPES = new Set(['fullscreen_exit']);

export const SECURITY_MESSAGES = {
  FIRST_ALERT:
    'Security Alert 1/2: You have switched away from the examination window. Please remain on the examination page.',
  FINAL_WARNING:
    'Final Warning 2/2: One more security violation will automatically terminate your examination.',
  TERMINATED:
    'Examination Terminated: You have exceeded the maximum permitted security violations. Your examination has been automatically submitted.',
};

/**
 * Generates an initial client-side mirror of authoritative PostgreSQL security state.
 */
export function createInitialSecurityState(overrides = {}) {
  return {
    sessionId: null,
    maxTabViolations: DEFAULT_MAX_TAB_VIOLATIONS,
    maxFullscreenViolations: DEFAULT_MAX_FULLSCREEN_VIOLATIONS,
    tabViolationCount: 0,
    fullscreenViolationCount: 0,
    totalViolationCount: 0,
    warningStage: 0,
    securityStatus: 'monitoring',
    isTerminated: false,
    terminationReason: '',
    terminatedAt: null,
    requireFullscreen: true,
    enableDevtoolsGuard: true,
    bannerType: '',
    bannerMessage: '',
    ...overrides,
  };
}

/**
 * Maps an authoritative server payload (snake_case RPC response) cleanly to client state.
 */
export function mapServerSecurityState(row, currentLocal = {}) {
  if (!row || typeof row !== 'object') {
    return createInitialSecurityState(currentLocal);
  }

  const maxTab = Math.max(1, Number(row.max_tab_violations ?? currentLocal.maxTabViolations ?? DEFAULT_MAX_TAB_VIOLATIONS));
  const maxFs = Math.max(1, Number(row.max_fullscreen_violations ?? currentLocal.maxFullscreenViolations ?? DEFAULT_MAX_FULLSCREEN_VIOLATIONS));
  const tabCount = Math.max(Number(row.tab_violation_count ?? 0), Number(currentLocal.tabViolationCount ?? 0));
  const fsCount = Math.max(Number(row.fullscreen_violation_count ?? 0), Number(currentLocal.fullscreenViolationCount ?? 0));
  const isTerminated = Boolean(row.is_terminated || currentLocal.isTerminated);

  let warningStage = Math.max(Number(row.warning_stage ?? 0), Number(currentLocal.warningStage ?? 0));
  if (isTerminated) {
    warningStage = Math.max(warningStage, 3);
  }

  let bannerType = currentLocal.bannerType || '';
  let bannerMessage = currentLocal.bannerMessage || '';

  if (isTerminated) {
    bannerType = 'danger';
    bannerMessage = SECURITY_MESSAGES.TERMINATED;
  } else if (tabCount >= 2 || fsCount >= maxFs) {
    bannerType = 'danger';
    bannerMessage =
      tabCount >= 2
        ? SECURITY_MESSAGES.FINAL_WARNING
        : `Final Fullscreen Warning ${fsCount}/${maxFs}: One more fullscreen exit will automatically terminate your examination.`;
  } else if (tabCount === 1 || fsCount === 1) {
    bannerType = 'warning';
    bannerMessage =
      tabCount === 1
        ? SECURITY_MESSAGES.FIRST_ALERT
        : `Fullscreen Warning ${fsCount}/${maxFs}: You exited fullscreen examination mode. Re-enter fullscreen to continue.`;
  }

  return {
    ...createInitialSecurityState(currentLocal),
    sessionId: row.session_id || currentLocal.sessionId || null,
    maxTabViolations: maxTab,
    maxFullscreenViolations: maxFs,
    tabViolationCount: tabCount,
    fullscreenViolationCount: fsCount,
    totalViolationCount: Math.max(Number(row.total_violation_count ?? 0), Number(currentLocal.totalViolationCount ?? 0)),
    warningStage,
    securityStatus: isTerminated ? 'terminated' : row.security_status || currentLocal.securityStatus || 'monitoring',
    isTerminated,
    terminationReason: row.termination_reason || currentLocal.terminationReason || '',
    terminatedAt: row.terminated_at || currentLocal.terminatedAt || null,
    requireFullscreen: row.require_fullscreen !== undefined ? Boolean(row.require_fullscreen) : Boolean(currentLocal.requireFullscreen ?? true),
    enableDevtoolsGuard: row.enable_devtools_guard !== undefined ? Boolean(row.enable_devtools_guard) : Boolean(currentLocal.enableDevtoolsGuard ?? true),
    bannerType,
    bannerMessage,
  };
}

/**
 * Pure deterministic transition for an incoming security event.
 * Enforces cooldown deduplication, exact 2-warning allowance (3rd terminates),
 * configurable fullscreen exit limit, and preserves monotonic counters.
 */
export function evaluateSecurityTransition(state, { eventType, nowMs = Date.now(), lastTabStrikeMs = 0 } = {}) {
  const prev = createInitialSecurityState(state);
  const type = String(eventType || '').toLowerCase().trim();

  if (prev.isTerminated) {
    return {
      accepted: false,
      ignoredReason: 'already_terminated',
      nextState: prev,
      shouldTerminate: false,
      terminationReason: prev.terminationReason,
    };
  }

  if (TAB_STRIKE_EVENT_TYPES.has(type)) {
    if (lastTabStrikeMs && nowMs - lastTabStrikeMs < TAB_SWITCH_COOLDOWN_MS) {
      return {
        accepted: false,
        ignoredReason: 'burst_cooldown',
        nextState: prev,
        shouldTerminate: false,
        terminationReason: '',
      };
    }

    const nextTab = prev.tabViolationCount + 1;
    const maxTab = Math.max(1, prev.maxTabViolations || DEFAULT_MAX_TAB_VIOLATIONS);
    const exceeds = nextTab > maxTab;

    if (exceeds) {
      const nextState = {
        ...prev,
        tabViolationCount: nextTab,
        totalViolationCount: prev.totalViolationCount + 1,
        warningStage: 3,
        securityStatus: 'terminated',
        isTerminated: true,
        terminationReason: TERMINATION_REASONS.TAB_SWITCH,
        terminatedAt: new Date(nowMs).toISOString(),
        bannerType: 'danger',
        bannerMessage: SECURITY_MESSAGES.TERMINATED,
      };
      return {
        accepted: true,
        nextState,
        shouldTerminate: true,
        terminationReason: TERMINATION_REASONS.TAB_SWITCH,
      };
    }

    const isFinal = nextTab >= maxTab;
    const nextState = {
      ...prev,
      tabViolationCount: nextTab,
      totalViolationCount: prev.totalViolationCount + 1,
      warningStage: Math.max(prev.warningStage, nextTab),
      securityStatus: isFinal ? 'final_warning_2' : 'warned_1',
      bannerType: isFinal ? 'danger' : 'warning',
      bannerMessage: isFinal ? SECURITY_MESSAGES.FINAL_WARNING : SECURITY_MESSAGES.FIRST_ALERT,
    };
    return {
      accepted: true,
      nextState,
      shouldTerminate: false,
      terminationReason: '',
    };
  }

  if (FULLSCREEN_STRIKE_EVENT_TYPES.has(type)) {
    const nextFs = prev.fullscreenViolationCount + 1;
    const maxFs = Math.max(1, prev.maxFullscreenViolations || DEFAULT_MAX_FULLSCREEN_VIOLATIONS);
    const exceeds = nextFs > maxFs;

    if (exceeds) {
      const nextState = {
        ...prev,
        fullscreenViolationCount: nextFs,
        totalViolationCount: prev.totalViolationCount + 1,
        warningStage: Math.max(prev.warningStage, 3),
        securityStatus: 'terminated',
        isTerminated: true,
        terminationReason: TERMINATION_REASONS.FULLSCREEN_EXIT,
        terminatedAt: new Date(nowMs).toISOString(),
        bannerType: 'danger',
        bannerMessage: SECURITY_MESSAGES.TERMINATED,
      };
      return {
        accepted: true,
        nextState,
        shouldTerminate: true,
        terminationReason: TERMINATION_REASONS.FULLSCREEN_EXIT,
      };
    }

    const isFinal = nextFs >= maxFs;
    const nextState = {
      ...prev,
      fullscreenViolationCount: nextFs,
      totalViolationCount: prev.totalViolationCount + 1,
      warningStage: Math.max(prev.warningStage, isFinal ? 2 : 1),
      securityStatus: prev.securityStatus === 'final_warning_2' || isFinal ? 'final_warning_2' : 'warned_1',
      bannerType: isFinal ? 'danger' : 'warning',
      bannerMessage: isFinal
        ? `Final Fullscreen Warning ${nextFs}/${maxFs}: One more fullscreen exit will automatically terminate your examination.`
        : `Fullscreen Alert ${nextFs}/${maxFs}: You exited fullscreen mode. Click "Re-enter Fullscreen" to resume safely.`,
    };
    return {
      accepted: true,
      nextState,
      shouldTerminate: false,
      terminationReason: '',
    };
  }

  // Audit/restricted-action telemetry event (blocked UI action; logs without resetting strikes)
  const nextState = {
    ...prev,
    totalViolationCount: prev.totalViolationCount + 1,
  };
  return {
    accepted: true,
    nextState,
    shouldTerminate: false,
    terminationReason: '',
  };
}

/**
 * Classifies keyboard events against restricted shortcuts during active exams.
 * Accessibility & navigation keys (Tab, Space, Enter, Arrows) remain unrestricted.
 */
export function classifyRestrictedShortcut(e) {
  if (!e) return null;

  const key = String(e.key || '');
  const upper = key.toUpperCase();
  const hasPrimaryModifier = Boolean(e.ctrlKey || e.metaKey);

  if (key === 'F12') {
    return { blocked: true, eventType: 'devtools_suspect', label: 'F12 (Developer Tools)' };
  }
  if (key === 'F5' || (hasPrimaryModifier && upper === 'R')) {
    return { blocked: true, eventType: 'restricted_shortcut', label: 'Page Reload Shortcut' };
  }
  if (hasPrimaryModifier && e.shiftKey && ['I', 'J', 'C', 'K'].includes(upper)) {
    return {
      blocked: true,
      eventType: 'devtools_suspect',
      label: `Ctrl/Cmd+Shift+${upper} (Developer Tools)`,
    };
  }
  if (hasPrimaryModifier && ['C', 'V', 'X'].includes(upper)) {
    return {
      blocked: true,
      eventType: 'clipboard_attempt',
      label: `Ctrl/Cmd+${upper} (Clipboard Action)`,
    };
  }
  if (hasPrimaryModifier && ['A', 'U', 'S', 'P'].includes(upper)) {
    return {
      blocked: true,
      eventType: 'restricted_shortcut',
      label: `Ctrl/Cmd+${upper}`,
    };
  }
  if (key === 'PrintScreen') {
    return { blocked: true, eventType: 'restricted_shortcut', label: 'PrintScreen' };
  }

  return null;
}

/**
 * Formats security event identifiers into clear administrator-facing labels.
 */
export function formatSecurityEventLabel(eventType) {
  const labels = {
    session_started: 'Security Session Started',
    page_refresh_resume: 'Page Refreshed / Resumed',
    tab_switch: 'Tab Switch / Hidden',
    window_blur: 'Window Focus Lost',
    visibility_hidden: 'Tab / Browser Minimized',
    window_minimize: 'Browser Minimized',
    fullscreen_exit: 'Fullscreen Exited',
    fullscreen_restored: 'Fullscreen Restored',
    restricted_shortcut: 'Blocked Keyboard Shortcut',
    clipboard_attempt: 'Blocked Copy / Paste',
    context_menu_attempt: 'Blocked Right-Click Menu',
    devtools_suspect: 'Developer Tools Activity',
    navigation_attempt: 'Blocked Page Navigation',
    duplicate_tab_blocked: 'Duplicate Exam Tab Blocked',
    exam_terminated: 'Exam Automatically Terminated',
    network_disconnected: 'Network Connection Lost (Non-Punitive)',
    network_reconnected: 'Network Connection Restored',
    concurrent_session_rejected: 'Concurrent Session Blocked',
    session_hijack_blocked: 'Unauthorized Session Access Blocked',
    session_expired: 'Examination Session Expired',
    tamper_detected: 'Anti-Tampering Check Flagged',
    rate_limit_exceeded: 'Suspicious API Burst Detected',
    unsupported_browser_warning: 'Browser Capability Advisory',
    automation_suspect: 'Browser Automation Signal Detected',
    auth_failure: 'Authentication Failure Alert',
  };
  return labels[eventType] || String(eventType || 'Security Event');
}
