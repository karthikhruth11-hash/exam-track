/**
 * Server-side authentication and data access bridge powered by Vercel Neon Postgres
 * (when DATABASE_URL / POSTGRES_URL is configured) with SQLite fallback for isolated tests.
 */
import { resolveCallerFromSessionToken } from '../../../server/db/authRepo.mjs';
import { createWorkflowRestBridge } from '../../../server/db/queryEngine.mjs';
import { executeLocalRpc } from '../../../server/db/rpcRouter.mjs';
import { getDatabase } from '../../../server/db/sqliteDb.mjs';

export function getSupabaseServerConfig(env = {}) {
  const url = String(env.SUPABASE_URL || env.VITE_SUPABASE_URL || '').trim().replace(/\/$/, '');
  const anonKey = String(env.SUPABASE_ANON_KEY || env.VITE_SUPABASE_ANON_KEY || '').trim();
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

export async function createAnonPostgrestClient(_env = {}, sessionToken = '') {
  const db = await getDatabase();
  const caller = await resolveCallerFromSessionToken(db, sessionToken);
  return createWorkflowRestBridge(db, caller, executeLocalRpc);
}

export async function authenticateSupabaseCaller(authHeader, _env = {}, clientInfoHeader = '') {
  const token = extractSessionToken(authHeader, clientInfoHeader);
  if (!token) {
    const err = new Error('Missing active session Bearer token.');
    err.statusCode = 401;
    throw err;
  }

  const db = await getDatabase();
  const caller = await resolveCallerFromSessionToken(db, token);
  if (!caller?.user?.id) {
    const err = new Error('Invalid or expired authentication session.');
    err.statusCode = 401;
    throw err;
  }

  return {
    user: caller.user,
    account: caller.account || null,
    caller,
    db,
    token,
  };
}

export async function createAuthedSupabaseClient(auth = {}) {
  const db = auth.db || (await getDatabase());
  const caller = auth.caller || (await resolveCallerFromSessionToken(db, auth.token || ''));
  return createWorkflowRestBridge(db, caller, executeLocalRpc);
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
 * Optional legacy Admin helper retained for compatibility when external service-role credentials are supplied.
 */
export function createSupabaseAuthAdminClient(env = {}) {
  const { url } = getSupabaseServerConfig(env);
  const serviceKey = getSupabaseServiceRoleKey(env);
  if (!url || !serviceKey) {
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
        throw new Error(r.payload?.msg || r.payload?.message || 'Failed to delete legacy Auth account.');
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
