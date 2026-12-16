/**
 * Client-side cooldown and rate-limit protection for authentication email flows.
 * Prevents duplicate rapid submissions across clicks and page reloads without replacing backend limits.
 */

const MEMORY_COOLDOWNS = new Map();
const STORAGE_PREFIX = '__examtrack_auth_cd__:';

export const RATE_LIMIT_ERROR_MESSAGE =
  'Too many registration attempts. Please wait before trying again.';

function readStoredExpiry(key) {
  const storageKey = `${STORAGE_PREFIX}${key}`;
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      const raw = window.sessionStorage.getItem(storageKey);
      if (raw) {
        const parsed = Number(raw);
        if (Number.isFinite(parsed)) {
          return parsed;
        }
      }
    }
  } catch {
    // Ignore restricted sessionStorage contexts cleanly
  }
  return MEMORY_COOLDOWNS.get(storageKey) || 0;
}

function writeStoredExpiry(key, expiresAtMs) {
  const storageKey = `${STORAGE_PREFIX}${key}`;
  if (expiresAtMs <= 0) {
    MEMORY_COOLDOWNS.delete(storageKey);
    try {
      if (typeof window !== 'undefined' && window.sessionStorage) {
        window.sessionStorage.removeItem(storageKey);
      }
    } catch {
      // Ignore storage errors
    }
    return;
  }

  MEMORY_COOLDOWNS.set(storageKey, expiresAtMs);
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      window.sessionStorage.setItem(storageKey, String(expiresAtMs));
    }
  } catch {
    // Ignore storage errors
  }
}

export function getAuthCooldownSeconds(scopeKey) {
  if (!scopeKey) return 0;
  const expiresAt = readStoredExpiry(scopeKey);
  const remainingMs = expiresAt - Date.now();
  if (remainingMs <= 0) {
    return 0;
  }
  return Math.ceil(remainingMs / 1000);
}

export function startAuthCooldown(scopeKey, durationSeconds = 60) {
  if (!scopeKey) return 0;
  const secs = Math.max(1, Number(durationSeconds) || 60);
  const expiresAt = Date.now() + secs * 1000;
  writeStoredExpiry(scopeKey, expiresAt);
  return secs;
}

export function clearAuthCooldown(scopeKey) {
  if (!scopeKey) return;
  writeStoredExpiry(scopeKey, 0);
}

export function assertAuthNotRateLimited(scopeKey) {
  const remaining = getAuthCooldownSeconds(scopeKey);
  if (remaining > 0) {
    const err = new Error(RATE_LIMIT_ERROR_MESSAGE);
    err.isRateLimit = true;
    err.retryAfterSeconds = remaining;
    throw err;
  }
}
