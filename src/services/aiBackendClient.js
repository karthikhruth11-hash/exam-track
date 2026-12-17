import { getManualSessionToken } from '@/lib/manualSessionStorage';
import { supabase } from '@/lib/supabaseClient';

const RAW_AI_API_BASE = (import.meta.env.VITE_AI_API_BASE || '').trim().replace(/\/+$/, '');

export function ensureSupabaseClient() {
  if (!supabase) {
    throw new Error('Local database client is not initialized.');
  }
  return supabase;
}

export async function getAccessToken() {
  const token = getManualSessionToken();
  if (!token) {
    throw new Error('Active authenticated session required.');
  }
  return token;
}

function buildApiUrl(endpointName) {
  return RAW_AI_API_BASE ? `${RAW_AI_API_BASE}/api/${endpointName}` : `/api/${endpointName}`;
}

/**
 * Invokes an AI, Admin, or Security backend endpoint on the local Node.js server (/api/*)
 * or configured VITE_AI_API_BASE.
 */
export async function invokeBackendEndpoint(
  endpointName,
  payload = {},
  { timeoutMs = 180000 } = {},
) {
  const token = await getAccessToken();
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  let apiReachable = false;
  let apiFailureReason;
  try {
    const res = await fetch(buildApiUrl(endpointName), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'x-client-info': `examtrack-web/2.0;session=${token}`,
      },
      body: JSON.stringify(payload || {}),
      signal: controller.signal,
    });

    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      apiReachable = true;
      const json = await res.json();
      if (!res.ok || json?.ok === false) {
        throw new Error(json?.error || `Backend endpoint error (HTTP ${res.status}).`);
      }
      return json?.data ?? json;
    }

    if (res.status === 404) {
      apiFailureReason = `Backend endpoint /api/${endpointName} was not found (HTTP 404). Ensure the Node backend server ("npm run dev" or "npm run ai:server") is running.`;
    } else if (res.status === 502 || res.status === 503 || res.status === 504) {
      apiFailureReason = `Local backend server is unreachable or restarting for /api/${endpointName} (HTTP ${res.status}). Ensure "npm run dev" or "npm run ai:server" is running and try again.`;
    } else {
      apiReachable = true;
      throw new Error(`Unexpected response from /api/${endpointName} (HTTP ${res.status}).`);
    }
  } catch (err) {
    if (apiReachable) {
      throw err;
    }
    if (err?.name === 'AbortError') {
      apiFailureReason = `Backend request to /api/${endpointName} timed out after ${Math.round(timeoutMs / 1000)} seconds.`;
    } else {
      apiFailureReason = `Connection to /api/${endpointName} was interrupted (${err?.message || 'network reset'}). Ensure "npm run dev" or "npm run ai:server" is running and retry.`;
    }
  } finally {
    clearTimeout(timeoutId);
  }

  throw new Error(
    apiFailureReason ||
      `Backend endpoint (/api/${endpointName}) is not reachable. Start the local server with "npm run dev".`,
  );
}

/**
 * Checks whether local /api/ai-health is reachable and configured with AI providers.
 */
export async function checkBackendHealthStatus() {
  let token;
  try {
    token = await getAccessToken();
  } catch {
    return {
      reachable: false,
      ready: false,
      hasGemini: false,
      hasGroq: false,
      hasOpenAi: false,
      hasOllama: false,
      runtime: 'none',
    };
  }

  try {
    const res = await fetch(buildApiUrl('ai-health'), {
      headers: {
        Authorization: `Bearer ${token}`,
        'x-client-info': `examtrack-web/2.0;session=${token}`,
      },
    });
    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      const json = await res.json();
      if (res.ok && json?.ok) {
        return { reachable: true, ...json };
      }
    }
  } catch {
    // Local backend not reachable yet
  }

  return {
    reachable: false,
    ready: false,
    hasGemini: false,
    hasGroq: false,
    hasOpenAi: false,
    hasOllama: false,
    runtime: 'none',
  };
}
