/**
 * Real-Time Tab-Switching, Window Blur & Browser Minimization Detector.
 * Deduplicates rapid simultaneous focus + visibility transitions so a single user
 * window switch is counted strictly once.
 */

export function attachTabSwitchDetector({
  suppressBlurUntilRef,
  onTabStrike,
  onFocusReturn,
} = {}) {
  let blurTimerId = null;
  let isAway = false;

  const clearPendingBlur = () => {
    if (blurTimerId) {
      window.clearTimeout(blurTimerId);
      blurTimerId = null;
    }
  };

  const handleVisibilityChange = () => {
    if (document.hidden) {
      clearPendingBlur();
      isAway = true;
      onTabStrike?.('tab_switch', {
        visibility_state: document.visibilityState,
        fullscreen: Boolean(document.fullscreenElement),
      });
    } else {
      isAway = false;
      onFocusReturn?.();
    }
  };

  const handleWindowBlur = () => {
    clearPendingBlur();
    blurTimerId = window.setTimeout(() => {
      blurTimerId = null;
      if (document.hidden) {
        return;
      }
      if (suppressBlurUntilRef?.current && Date.now() <= suppressBlurUntilRef.current) {
        return;
      }
      if (!document.hasFocus() && !isAway) {
        isAway = true;
        onTabStrike?.('window_blur', {
          reason: 'Examination window lost focus',
        });
      }
    }, 180);
  };

  const handleWindowFocus = () => {
    clearPendingBlur();
    isAway = false;
    onFocusReturn?.();
  };

  document.addEventListener('visibilitychange', handleVisibilityChange);
  window.addEventListener('blur', handleWindowBlur);
  window.addEventListener('focus', handleWindowFocus);

  return () => {
    clearPendingBlur();
    document.removeEventListener('visibilitychange', handleVisibilityChange);
    window.removeEventListener('blur', handleWindowBlur);
    window.removeEventListener('focus', handleWindowFocus);
  };
}

export const TabSwitchDetector = {
  attach: attachTabSwitchDetector,
};
