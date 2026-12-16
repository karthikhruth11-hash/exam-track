import { supabase } from '@/lib/supabaseClient';
import { isMissingSecurityMigrationError } from '@/services/examSecurityService';

function getTabTokenStorageKey(attemptId) {
  return `examtrack_tab_token_${attemptId}`;
}

/**
 * Generates or retrieves the persistent per-tab session token surviving page reloads
 * in the same tab while isolating duplicate tabs or separate browsers.
 */
export function getOrCreateTabSessionToken(attemptId) {
  if (!attemptId) return '';
  try {
    const key = getTabTokenStorageKey(attemptId);
    let token = window.sessionStorage.getItem(key);
    if (!token) {
      token =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
      window.sessionStorage.setItem(key, token);
    }
    return token;
  } catch {
    return `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  }
}

/**
 * Privacy-preserving minimal browser/device session signature (no webcam, mic, PII, or biometrics).
 */
export function buildMinimalDeviceSignature() {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return 'server-runtime';
  }
  const parts = [
    navigator.platform || 'unknown',
    navigator.language || 'en',
    Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    `${window.screen?.width || 0}x${window.screen?.height || 0}`,
    String(navigator.hardwareConcurrency || 0),
  ];
  // Simple deterministic FNV-1a hex digest without invasive APIs
  let hash = 2166136261;
  const raw = parts.join('|');
  for (let i = 0; i < raw.length; i += 1) {
    hash ^= raw.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `dev_${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

/**
 * Inspects browser & device security capabilities gently without blocking legitimate limited devices.
 */
export function inspectDeviceAndBrowserCapabilities() {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return {
      fullscreenSupported: false,
      secureContext: true,
      storageAvailable: true,
      automationSuspect: false,
      warnings: [],
    };
  }

  let storageAvailable = true;
  try {
    window.localStorage.setItem('__exam_cap_probe__', '1');
    window.localStorage.removeItem('__exam_cap_probe__');
  } catch {
    storageAvailable = false;
  }

  const fullscreenSupported = Boolean(
    document.fullscreenEnabled && document.documentElement?.requestFullscreen,
  );
  const secureContext = Boolean(window.isSecureContext);
  const automationSuspect = Boolean(navigator.webdriver);

  const warnings = [];
  if (!secureContext && window.location?.hostname !== 'localhost' && window.location?.hostname !== '127.0.0.1') {
    warnings.push('Unencrypted connection detected; HTTPS is recommended for examination integrity.');
  }
  if (!fullscreenSupported) {
    warnings.push('Fullscreen API is limited on this browser/device; window monitoring remains active.');
  }
  if (!storageAvailable) {
    warnings.push('Browser local storage is restricted; offline answer buffering may be limited.');
  }

  return {
    fullscreenSupported,
    secureContext,
    storageAvailable,
    automationSuspect,
    warnings,
  };
}

/**
 * Watches same-origin browser tabs via BroadcastChannel to prevent duplicate concurrent sessions.
 */
export function attachDuplicateTabMonitor({ attemptId, clientToken, onDuplicateBlocked } = {}) {
  if (!attemptId || typeof BroadcastChannel === 'undefined') {
    return () => {};
  }

  const channel = new BroadcastChannel(`examtrack_sec_${attemptId}`);
  channel.onmessage = (event) => {
    const data = event?.data || {};
    if (!data.token || data.token === clientToken) return;

    if (data.type === 'PROBE') {
      channel.postMessage({ type: 'ALIVE', token: clientToken });
    } else if (data.type === 'ALIVE') {
      onDuplicateBlocked?.();
    }
  };

  channel.postMessage({ type: 'PROBE', token: clientToken });
  return () => channel.close();
}

/**
 * Verifies examination session ownership, expiry, and device exclusivity against PostgreSQL.
 */
export async function verifySessionWithServer({
  attemptId,
  clientToken,
  deviceFingerprint,
  browserCapabilities,
}) {
  if (!supabase) {
    return { authorized: true, migrationMissing: true };
  }
  const { data, error } = await supabase.rpc('student_verify_exam_session', {
    p_attempt_id: attemptId,
    p_client_token: clientToken,
    p_device_fingerprint: deviceFingerprint || null,
    p_browser_capabilities: browserCapabilities || {},
  });

  if (error) {
    if (isMissingSecurityMigrationError(error)) {
      return { authorized: true, migrationMissing: true };
    }
    throw new Error(error.message || 'Session security verification failed.');
  }

  return data || { authorized: true };
}

export const SessionProtectionService = {
  getOrCreateTabSessionToken,
  buildMinimalDeviceSignature,
  inspectDeviceAndBrowserCapabilities,
  attachDuplicateTabMonitor,
  verifySessionWithServer,
};
