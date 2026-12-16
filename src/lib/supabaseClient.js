import { createClient } from '@supabase/supabase-js';
import { getManualSessionToken } from '@/lib/manualSessionStorage';

const rawSupabaseUrl = (import.meta.env.VITE_SUPABASE_URL || '').trim();
const rawSupabaseAnonKey = (import.meta.env.VITE_SUPABASE_ANON_KEY || '').trim();

const PLACEHOLDER_URL = 'https://your-project-id.supabase.co';
const PLACEHOLDER_KEY = 'your-supabase-anon-public-key';

function isValidHttpUrl(value) {
  if (!value || value === PLACEHOLDER_URL) {
    return false;
  }

  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function isValidAnonKey(value) {
  return Boolean(value) && value !== PLACEHOLDER_KEY && value.length >= 20;
}

/**
 * Inspects current frontend environment variables without throwing or exposing secrets.
 */
export function getSupabaseConfigStatus() {
  const hasValidUrl = isValidHttpUrl(rawSupabaseUrl);
  const hasValidKey = isValidAnonKey(rawSupabaseAnonKey);
  const isConfigured = hasValidUrl && hasValidKey;

  let maskedHost = 'Not configured';
  if (hasValidUrl) {
    try {
      maskedHost = new URL(rawSupabaseUrl).host;
    } catch {
      maskedHost = 'Invalid URL';
    }
  }

  return {
    isConfigured,
    hasValidUrl,
    hasValidKey,
    maskedHost,
    statusLabel: isConfigured ? 'Connected' : 'Pending Phase 2 Setup',
  };
}

/**
 * Shared Supabase browser client.
 * Returns null in Phase 1 until VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY are added in Phase 2.
 */
function manualAuthAwareFetch(input, init = {}) {
  const token = getManualSessionToken();
  const headers = new Headers(init?.headers || {});
  headers.delete('X-Client-Info');
  headers.set('x-client-info', token ? `examtrack-web/2.0;session=${token}` : 'examtrack-web/2.0');
  return fetch(input, { ...init, headers });
}

export const supabase =
  isValidHttpUrl(rawSupabaseUrl) && isValidAnonKey(rawSupabaseAnonKey)
    ? createClient(rawSupabaseUrl, rawSupabaseAnonKey, {
        auth: {
          autoRefreshToken: false,
          persistSession: false,
          detectSessionInUrl: false,
        },
        global: {
          fetch: manualAuthAwareFetch,
        },
      })
    : null;
