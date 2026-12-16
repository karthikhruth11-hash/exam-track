/**
 * Server-side PostgREST helper authenticating callers via manual PostgreSQL
 * session tokens (public.manual_auth_sessions) instead of Supabase GoTrue Auth.
 * Uses only public Supabase URL + anon/publishable key while keeping strict
 * PostgreSQL Row Level Security active on every request.
 */

export function getSupabaseServerConfig(env = {}) {
  const url = String(env.SUPABASE_URL || env.VITE_SUPABASE_URL || '').trim().replace(/\/$/, '');
  const anonKey = String(env.SUPABASE_ANON_KEY || env.VITE_SUPABASE_ANON_KEY || '').trim();
  if (!url || !anonKey) {
    throw new Error('Server Supabase configuration missing (SUPABASE_URL / VITE_SUPABASE_URL).');
  }
  return { url, anonKey };
}

export function extractSessionToken(authHeader, clientInfoHeader = '') {
  const bearer = String(authHeader || '').replace(/^Bearer\s+/i, '').trim();
  if (bearer) {
    return bearer;
  }
  const match = String(clientInfoHeader || '').match(/session=([A-Za-z0-9_-]{32,128})/);
  return match ? match[1] : '';
}

export function createAnonPostgrestClient(env = {}, sessionToken = '') {
  const { url, anonKey } = getSupabaseServerConfig(env);
  const cleanToken = String(sessionToken || '').trim();
  const baseHeaders = {
    apikey: anonKey,
    'Content-Type': 'application/json',
    'x-client-info': cleanToken
      ? `examtrack-server/2.0;session=${cleanToken}`
      : 'examtrack-server/2.0',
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

export async function authenticateSupabaseCaller(authHeader, env = {}, clientInfoHeader = '') {
  const token = extractSessionToken(authHeader, clientInfoHeader);
  if (!token) {
    const err = new Error('Missing active session Bearer token.');
    err.statusCode = 401;
    throw err;
  }

  const { url, anonKey } = getSupabaseServerConfig(env);
  const client = createAnonPostgrestClient(env, token);
  let verified;
  try {
    verified = await client.rpc('manual_verify_session_token', {
      p_session_token: token,
    });
  } catch (rpcErr) {
    const err = new Error(rpcErr?.message || 'Unable to verify PostgreSQL authentication session.');
    err.statusCode = rpcErr?.statusCode || 401;
    throw err;
  }

  if (!verified?.valid || !verified?.user?.id) {
    const err = new Error(verified?.reason || 'Invalid or expired authentication session.');
    err.statusCode = 401;
    throw err;
  }

  return {
    user: verified.user,
    account: verified.account || null,
    token,
    url,
    anonKey,
  };
}

export function createAuthedSupabaseClient({ url, anonKey, token }) {
  return createAnonPostgrestClient(
    { SUPABASE_URL: url, SUPABASE_ANON_KEY: anonKey },
    token,
  );
}

export async function requireStaffCaller(restClient) {
  const isStaff = await restClient.rpc('is_staff', {});
  if (isStaff !== true) {
    const err = new Error('Forbidden: only authorized administrators or teachers may run AI quiz generation.');
    err.statusCode = 403;
    throw err;
  }
}

export async function requireAdminCaller(restClient) {
  const isAdmin = await restClient.rpc('is_admin', {});
  if (isAdmin !== true) {
    const err = new Error('Forbidden: exclusive administrator privileges are required.');
    err.statusCode = 403;
    throw err;
  }
}

export function getSupabaseServiceRoleKey(env = {}) {
  return String(
    env.SUPABASE_SERVICE_ROLE_KEY || env.SB_SECRET_KEY || env.SUPABASE_SECRET_KEY || '',
  ).trim();
}

/**
 * Backend-only Supabase Admin REST & Storage client using SUPABASE_SERVICE_ROLE_KEY.
 * Never used in frontend code.
 */
export function createSupabaseAuthAdminClient(env = {}) {
  const { url } = getSupabaseServerConfig(env);
  const serviceKey = getSupabaseServiceRoleKey(env);
  if (!serviceKey) {
    return null;
  }

  const baseHeaders = {
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
    'Content-Type': 'application/json',
  };

  async function adminFetch(pathname, options = {}) {
    const res = await fetch(`${url}${pathname}`, {
      ...options,
      headers: {
        ...baseHeaders,
        ...(options.headers || {}),
      },
      signal: AbortSignal.timeout(15000),
    });
    const text = await res.text();
    let payload = null;
    try {
      payload = text ? JSON.parse(text) : null;
    } catch {
      payload = text;
    }
    return { ok: res.ok, status: res.status, payload };
  }

  return {
    getAuthUserById: async (userId) => {
      const r = await adminFetch(`/auth/v1/admin/users/${encodeURIComponent(userId)}`, {
        method: 'GET',
      });
      if (!r.ok) {
        const err = new Error(r.payload?.msg || r.payload?.message || 'Auth user lookup failed.');
        err.statusCode = r.status === 404 ? 404 : 400;
        throw err;
      }
      return r.payload;
    },
    updateAuthUserById: async (userId, attributes) => {
      const r = await adminFetch(`/auth/v1/admin/users/${encodeURIComponent(userId)}`, {
        method: 'PUT',
        body: JSON.stringify(attributes || {}),
      });
      if (!r.ok) {
        throw new Error(r.payload?.msg || r.payload?.message || 'Unable to update Auth user account.');
      }
      return r.payload;
    },
    revokeUserSessions: async (userId) => {
      const r = await adminFetch(
        `/auth/v1/admin/users/${encodeURIComponent(userId)}/logout?scope=global`,
        { method: 'POST' },
      );
      return r.ok;
    },
    deleteAuthUser: async (userId) => {
      const r = await adminFetch(`/auth/v1/admin/users/${encodeURIComponent(userId)}`, {
        method: 'DELETE',
        body: JSON.stringify({ should_soft_delete: false }),
      });
      if (!r.ok && r.status !== 404) {
        throw new Error(r.payload?.msg || r.payload?.message || 'Failed to delete Supabase Auth account.');
      }
      return true;
    },
    cleanupUserStorageObjects: async (userId) => {
      const bucketsRes = await adminFetch('/storage/v1/bucket', { method: 'GET' });
      if (!bucketsRes.ok || !Array.isArray(bucketsRes.payload) || bucketsRes.payload.length === 0) {
        return 0;
      }

      let removedCount = 0;
      for (const bucket of bucketsRes.payload) {
        const listRes = await adminFetch(`/storage/v1/object/list/${encodeURIComponent(bucket.id)}`, {
          method: 'POST',
          body: JSON.stringify({ prefix: '', limit: 1000 }),
        });
        if (!listRes.ok || !Array.isArray(listRes.payload)) {
          continue;
        }
        const ownedPaths = listRes.payload
          .filter((item) => item?.owner === userId || item?.owner_id === userId)
          .map((item) => item.name)
          .filter(Boolean);
        if (ownedPaths.length > 0) {
          const delRes = await adminFetch(`/storage/v1/object/${encodeURIComponent(bucket.id)}`, {
            method: 'DELETE',
            body: JSON.stringify({ prefixes: ownedPaths }),
          });
          if (delRes.ok) {
            removedCount += ownedPaths.length;
          }
        }
      }
      return removedCount;
    },
  };
}
