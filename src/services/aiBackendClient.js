import { getManualSessionToken } from '@/lib/manualSessionStorage';
import { supabase } from '@/lib/supabaseClient';

const RAW_AI_API_BASE = (import.meta.env.VITE_AI_API_BASE || '').trim().replace(/\/+$/, '');

export function ensureSupabaseClient() {
  if (!supabase) {
    throw new Error('Supabase client is not configured.');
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

export async function tryInvokeApiRoute(
  endpointName,
  payload = {},
  { timeoutMs = 20000, includeSession = false } = {},
) {
  const token = getManualSessionToken();
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const headers = { 'Content-Type': 'application/json' };
    if (includeSession && token) {
      headers.Authorization = `Bearer ${token}`;
      headers['x-client-info'] = `examtrack-web/2.0;session=${token}`;
    }

    const res = await fetch(buildApiUrl(endpointName), {
      method: 'POST',
      headers,
      body: JSON.stringify(payload || {}),
      signal: controller.signal,
    });

    if (res.status === 404) {
      return { handled: false, data: null };
    }

    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      return { handled: false, data: null };
    }

    const json = await res.json();
    if (!res.ok || json?.ok === false) {
      throw new Error(json?.error || `Backend endpoint error (HTTP ${res.status}).`);
    }

    return { handled: true, data: json?.data ?? json };
  } catch (error) {
    if (error instanceof Error && !['AbortError', 'TypeError'].includes(error.name)) {
      throw error;
    }
    return { handled: false, data: null };
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Invokes an AI or Security backend endpoint across:
 * 1) Local Node server (/api/* via Vite proxy) or configured VITE_AI_API_BASE / Vercel API
 * 2) Supabase Edge Functions fallback (supabase.functions.invoke) for static deployments
 */
export async function invokeBackendEndpoint(
  endpointName,
  payload = {},
  { timeoutMs = 180000 } = {},
) {
  const client = ensureSupabaseClient();
  const token = await getAccessToken();

  let apiReachable = false;
  let apiFailureReason = null;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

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
      // Static deploy without /api routes: continue to Supabase Edge Function fallback.
    } else if (res.status === 502 || res.status === 503 || res.status === 504) {
      apiFailureReason = `Local/API backend server is unreachable or restarting for /api/${endpointName} (HTTP ${res.status}). Ensure "npm run dev" or "npm run ai:server" is running and try again.`;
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

  const { data: edgeData, error: edgeErr } = await client.functions.invoke(endpointName, {
    body: payload || {},
  });

  if (edgeErr) {
    if (apiFailureReason) {
      throw new Error(apiFailureReason);
    }
    throw new Error(
      edgeErr.message ||
        `Backend endpoint (${endpointName}) is not reachable yet. Run locally with "npm run dev" or deploy Supabase Edge Functions / Vercel API.`,
    );
  }

  if (edgeData?.ok === false) {
    throw new Error(edgeData.error || 'Backend Edge Function returned an error.');
  }

  return edgeData?.data ?? edgeData;
}

/**
 * Checks whether local/Vercel /api/ai-health or Supabase Edge Function ai-health is reachable and configured.
 */
export async function checkBackendHealthStatus() {
  const client = ensureSupabaseClient();
  const token = await getAccessToken();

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
    // Ignore and check Supabase Edge Function fallback cleanly
  }

  try {
    const { data, error } = await client.functions.invoke('ai-health', { body: {} });
    if (!error && data?.ok) {
      return { reachable: true, ...data };
    }
  } catch {
    // Neither backend reachable yet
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
