import { classifyRestrictedShortcut } from '../utils/examSecurityProtocol.js';

/**
 * Detects suspicious local clock manipulation relative to authoritative server_now timestamps.
 * Never allows local clock offsets to extend or alter deadlines cleanly enforced in PostgreSQL.
 */
export function detectClockManipulation({
  serverNowIso,
  previousOffsetMs = null,
  localNowMs = Date.now(),
  driftJumpThresholdMs = 120000,
} = {}) {
  if (!serverNowIso) {
    return { tampered: false, offsetMs: previousOffsetMs ?? 0, jumpMs: 0 };
  }
  const currentOffsetMs = new Date(serverNowIso).getTime() - localNowMs;
  if (previousOffsetMs === null || previousOffsetMs === undefined) {
    return { tampered: false, offsetMs: currentOffsetMs, jumpMs: 0 };
  }
  const jumpMs = Math.abs(currentOffsetMs - previousOffsetMs);
  return {
    tampered: jumpMs >= driftJumpThresholdMs,
    offsetMs: currentOffsetMs,
    jumpMs,
  };
}

/**
 * Attaches client-side anti-tampering DOM protections (keyboard shortcuts, clipboard, context menu,
 * history back-navigation guard, page reload warning, and docked-DevTools gap heuristic).
 */
export function attachAntiTamperingGuards({
  allowClipboardRestrictions = true,
  allowNavigationRestrictions = true,
  enableDevtoolsGuard = true,
  suppressBlurUntilRef,
  onBlockedAction,
  onTamperEvent,
} = {}) {
  let devtoolsLastReportedMs = 0;

  const onKeyDown = (e) => {
    const check = classifyRestrictedShortcut(e);
    if (!check?.blocked) return;

    if (check.eventType === 'clipboard_attempt' && !allowClipboardRestrictions) {
      return;
    }
    if (check.eventType === 'restricted_shortcut' && /reload/i.test(check.label) && !allowNavigationRestrictions) {
      return;
    }

    e.preventDefault();
    e.stopPropagation();
    onBlockedAction?.(check.eventType, `Restricted action blocked: ${check.label}.`, {
      shortcut: check.label,
    });
  };

  const onContextMenu = (e) => {
    e.preventDefault();
    onBlockedAction?.('context_menu_attempt', 'Right-click is disabled during active examinations.');
  };

  const onClipboardAction = (e) => {
    if (!allowClipboardRestrictions) return;
    e.preventDefault();
    onBlockedAction?.(
      'clipboard_attempt',
      'Copy and paste actions are restricted during active examinations.',
      { action: e.type },
    );
  };

  const onBeforeUnload = (e) => {
    if (!allowNavigationRestrictions) return;
    e.preventDefault();
    e.returnValue = '';
  };

  if (allowNavigationRestrictions) {
    try {
      window.history.pushState({ examSecurityGuard: true }, '', window.location.href);
    } catch {
      // Ignore restricted history contexts
    }
  }

  const onPopState = () => {
    if (!allowNavigationRestrictions) return;
    try {
      window.history.pushState({ examSecurityGuard: true }, '', window.location.href);
    } catch {
      // Ignore
    }
    onBlockedAction?.(
      'navigation_attempt',
      'Navigating away from an active examination is blocked.',
      { type: 'history_back' },
    );
  };

  const devtoolsTimerId = window.setInterval(() => {
    if (
      !enableDevtoolsGuard ||
      document.hidden ||
      (suppressBlurUntilRef?.current && Date.now() <= suppressBlurUntilRef.current)
    ) {
      return;
    }
    const widthGap = Math.abs((window.outerWidth || 0) - (window.innerWidth || 0));
    const heightGap = Math.abs((window.outerHeight || 0) - (window.innerHeight || 0));
    if (widthGap > 240 || heightGap > 240) {
      const nowMs = Date.now();
      if (nowMs - devtoolsLastReportedMs > 45000) {
        devtoolsLastReportedMs = nowMs;
        onTamperEvent?.('devtools_suspect', 'Developer tools / abnormal viewport activity logged for review.', {
          widthGap,
          heightGap,
        });
      }
    }
  }, 3500);

  document.addEventListener('keydown', onKeyDown, true);
  document.addEventListener('contextmenu', onContextMenu);
  document.addEventListener('copy', onClipboardAction);
  document.addEventListener('cut', onClipboardAction);
  document.addEventListener('paste', onClipboardAction);
  window.addEventListener('beforeunload', onBeforeUnload);
  window.addEventListener('popstate', onPopState);

  return () => {
    window.clearInterval(devtoolsTimerId);
    document.removeEventListener('keydown', onKeyDown, true);
    document.removeEventListener('contextmenu', onContextMenu);
    document.removeEventListener('copy', onClipboardAction);
    document.removeEventListener('cut', onClipboardAction);
    document.removeEventListener('paste', onClipboardAction);
    window.removeEventListener('beforeunload', onBeforeUnload);
    window.removeEventListener('popstate', onPopState);
  };
}

export const AntiTamperingService = {
  detectClockManipulation,
  attachGuards: attachAntiTamperingGuards,
  classifyRestrictedShortcut,
};
