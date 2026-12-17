import {
  ensureSupabaseClient,
  invokeBackendEndpoint,
} from '@/services/aiBackendClient';

/**
 * Fetches all registered system users (students, teachers, admins) for authorized administrators.
 */
export async function fetchAdminUsersDirectory({
  search = '',
  roleFilter = 'all',
  statusFilter = 'all',
} = {}) {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('admin_list_all_users', {
    p_search: String(search || '').trim() || null,
    p_role_filter: roleFilter || 'all',
    p_status_filter: statusFilter || 'all',
  });

  if (error) {
    throw new Error(error.message || 'Unable to load system user directory.');
  }

  return data || [];
}

/**
 * Fetches audit logs and security activity for a selected user account.
 */
export async function fetchAdminUserActivity(targetUserId) {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('admin_get_user_activity', {
    p_target_user_id: targetUserId,
  });

  if (error) {
    throw new Error(error.message || 'Unable to load user activity logs.');
  }

  return data || { audit_logs: [], security_events: [] };
}

/**
 * Shared helper calling /api/admin-users first and falling back directly to the
 * audited PostgreSQL RPC when deployed without a separate backend API server.
 */
async function invokeAdminUsersActionOrRpc(
  action,
  apiPayload,
  rpcName,
  rpcParams,
  fallbackErrorLabel,
) {
  try {
    return await invokeBackendEndpoint(
      'admin-users',
      { action, ...apiPayload },
      { timeoutMs: 20000 },
    );
  } catch (err) {
    const msg = String(err?.message || '');
    const isOfflineFallback =
      /unreachable|not reachable|not started|HTTP 404|Failed to send a request|network reset|timed out/i.test(
        msg,
      );
    if (!isOfflineFallback) {
      throw err;
    }

    const client = ensureSupabaseClient();
    const { data, error } = await client.rpc(rpcName, rpcParams);
    if (error) {
      throw new Error(error.message || fallbackErrorLabel, { cause: err });
    }
    return {
      ...(data || {}),
      fallbackRpcOnly: true,
    };
  }
}

/**
 * Queries whether the backend admin endpoint is reachable.
 */
export async function fetchAdminUserLifecycleCapabilities() {
  try {
    const res = await invokeBackendEndpoint(
      'admin-users',
      { action: 'capabilities' },
      { timeoutMs: 8000 },
    );
    return {
      reachable: true,
      hasBackendKey: Boolean(res?.hasServiceRole),
      manualPostgreSqlAuth: Boolean(res?.manualPostgreSqlAuth),
    };
  } catch {
    return { reachable: false, hasBackendKey: false, manualPostgreSqlAuth: true };
  }
}

/**
 * Activates, deactivates, or restores a user account while revoking sessions in PostgreSQL.
 */
export function setUserActiveLifecycle({ targetUserId, isActive, reason = '' }) {
  const cleanReason = String(reason || '').trim();
  return invokeAdminUsersActionOrRpc(
    'set_active',
    {
      targetUserId,
      isActive: Boolean(isActive),
      reason: cleanReason,
    },
    'admin_set_user_active_state',
    {
      p_target_user_id: targetUserId,
      p_is_active: Boolean(isActive),
      p_reason: cleanReason || null,
    },
    'Unable to update user active state.',
  );
}

/**
 * Permanently deletes a user account atomically inside PostgreSQL (and storage if configured).
 */
export async function permanentlyDeleteUserAccount({ targetUserId, confirmText, reason }) {
  const cleanReason = String(reason || '').trim();
  const cleanConfirm = String(confirmText || '').trim().toUpperCase();
  if (cleanConfirm !== 'DELETE') {
    throw new Error('Permanent deletion requires typing DELETE to confirm.');
  }
  if (!cleanReason) {
    throw new Error('Deletion reason is required for audit compliance.');
  }

  const res = await invokeAdminUsersActionOrRpc(
    'delete_user',
    {
      targetUserId,
      confirmText: cleanConfirm,
      reason: cleanReason,
    },
    'admin_purge_user_domain_data',
    {
      p_target_user_id: targetUserId,
      p_reason: cleanReason,
    },
    'Unable to permanently delete user account.',
  );
  return { deleted: true, ...res };
}

/**
 * Allows an authorized administrator to reset a user's password manually in PostgreSQL.
 */
export function resetUserPassword({ targetUserId, newPassword, reason = '' }) {
  const cleanReason = String(reason || '').trim();
  return invokeAdminUsersActionOrRpc(
    'reset_password',
    {
      targetUserId,
      newPassword,
      reason: cleanReason,
    },
    'manual_admin_reset_password',
    {
      p_target_user_id: targetUserId,
      p_new_password: newPassword,
      p_reason: cleanReason || null,
    },
    'Unable to reset user password.',
  );
}
