/**
 * Server-side Supabase Auth + PostgREST helper using caller's verified JWT.
 * Uses only public Supabase URL + anon key alongside the caller's Bearer token
 * so PostgreSQL RLS policies remain active on every read and write.
 */

export function getSupabaseServerConfig(env) {
  const url = String(env.SUPABASE_URL || env.VITE_SUPABASE_URL || '').trim().replace(/\/$/, '');
  const anonKey = String(env.SUPABASE_ANON_KEY || env.VITE_SUPABASE_ANON_KEY || '').trim();
  if (!url || !anonKey) {
    throw new Error('Server Supabase configuration missing (SUPABASE_URL / VITE_SUPABASE_URL).');
  }
  return { url, anonKey };
}

export async function authenticateSupabaseCaller(authHeader, env) {
  const token = String(authHeader || '').replace(/^Bearer\s+/i, '').trim();
  if (!token) {
    const err = new Error('Missing Authorization Bearer token.');
    err.statusCode = 401;
    throw err;
  }

  const { url, anonKey } = getSupabaseServerConfig(env);
  const res = await fetch(`${url}/auth/v1/user`, {
    headers: {
      apikey: anonKey,
      Authorization: `Bearer ${token}`,
    },
    signal: AbortSignal.timeout(10000),
  });

  if (!res.ok) {
    const err = new Error('Invalid or expired Supabase authentication session.');
    err.statusCode = 401;
    throw err;
  }

  const user = await res.json();
  if (!user?.id) {
    const err = new Error('Authenticated user identity unavailable.');
    err.statusCode = 401;
    throw err;
  }

  return { user, token, url, anonKey };
}

export function createAuthedSupabaseClient({ url, anonKey, token }) {
  const baseHeaders = {
    apikey: anonKey,
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };

  async function request(endpoint, options = {}) {
    const res = await fetch(`${url}/rest/v1/${endpoint}`, {
      ...options,
      headers: {
        ...baseHeaders,
        ...(options.headers || {}),
      },
      signal: AbortSignal.timeout(20000),
    });

    const text = await res.text();
    let payload = null;
    try {
      payload = text ? JSON.parse(text) : null;
    } catch {
      payload = text;
    }

    if (!res.ok) {
      const message =
        payload?.message || payload?.error || payload?.hint || `Supabase REST error (${res.status})`;
      const err = new Error(message);
      err.statusCode = res.status === 401 || res.status === 403 ? res.status : 400;
      throw err;
    }

    return payload;
  }

  return {
    rpc: (fnName, body = {}) =>
      request(`rpc/${fnName}`, {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    select: (tableQuery) =>
      request(tableQuery, {
        method: 'GET',
      }),
    insert: (table, rows, { upsert = false, onConflict = '' } = {}) => {
      const qs = onConflict ? `?on_conflict=${encodeURIComponent(onConflict)}` : '';
      const prefer = upsert
        ? 'resolution=merge-duplicates,return=representation'
        : 'return=representation';
      return request(`${table}${qs}`, {
        method: 'POST',
        headers: { Prefer: prefer },
        body: JSON.stringify(rows),
      });
    },
    update: (tableQuery, patch) =>
      request(tableQuery, {
        method: 'PATCH',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify(patch),
      }),
    remove: (tableQuery) =>
      request(tableQuery, {
        method: 'DELETE',
        headers: { Prefer: 'return=representation' },
      }),
  };
}

export async function requireStaffCaller(restClient) {
  const isStaff = await restClient.rpc('is_staff', {});
  if (isStaff !== true) {
    const err = new Error('Forbidden: only authorized administrators or teachers may run AI quiz generation.');
    err.statusCode = 403;
    throw err;
  }
}
