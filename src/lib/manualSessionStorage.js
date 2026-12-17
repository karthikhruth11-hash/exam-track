/**
 * Client-side persistence & cross-tab sync for manual PostgreSQL auth sessions.
 * Stores ONLY the signed-in user's opaque random session token (SHA-256 hashed server-side)
 * and UI display metadata — never stores passwords or Supabase GoTrue secrets.
 */

const STORAGE_KEY = '__examtrack_manual_session_v1__';
const SESSION_EVENT_NAME = 'examtrack-manual-session-changed';

function hasStorage() {
  try {
    return typeof window !== 'undefined' && Boolean(window.localStorage);
  } catch {
    return false;
  }
}

export function getManualSession() {
  if (!hasStorage()) {
    return null;
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || !parsed.sessionToken) {
      return null;
    }
    if (parsed.expiresAt && new Date(parsed.expiresAt).getTime() <= Date.now()) {
      window.localStorage.removeItem(STORAGE_KEY);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function getManualSessionToken() {
  return getManualSession()?.sessionToken || '';
}

export function notifyManualSessionChanged() {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.dispatchEvent(new CustomEvent(SESSION_EVENT_NAME));
  } catch {
    // Ignore non-DOM environments
  }
}

export function setManualSession(sessionData) {
  if (!hasStorage()) {
    return null;
  }
  const token = String(sessionData?.sessionToken || sessionData?.session_token || '').trim();
  if (!token) {
    clearManualSession();
    return null;
  }

  const normalized = {
    sessionToken: token,
    expiresAt: sessionData?.expiresAt || sessionData?.expires_at || null,
    user: sessionData?.user || null,
    account: sessionData?.account || null,
    updatedAt: new Date().toISOString(),
  };

  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(normalized));
  } catch {
    // Ignore storage quota errors
  }

  notifyManualSessionChanged();
  return normalized;
}

export function clearManualSession() {
  if (hasStorage()) {
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      // Ignore storage access errors
    }
  }
  notifyManualSessionChanged();
}

export function subscribeManualSessionChanges(listener) {
  if (typeof window === 'undefined' || typeof listener !== 'function') {
    return () => {};
  }

  const handleCustom = () => listener(getManualSession());
  const handleStorage = (event) => {
    if (!event || event.key === STORAGE_KEY || event.key === null) {
      listener(getManualSession());
    }
  };

  window.addEventListener(SESSION_EVENT_NAME, handleCustom);
  window.addEventListener('storage', handleStorage);

  return () => {
    window.removeEventListener(SESSION_EVENT_NAME, handleCustom);
    window.removeEventListener('storage', handleStorage);
  };
}
