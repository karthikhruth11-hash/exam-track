import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { handleAdminUsersRequest } from '../supabase/functions/_shared/adminUsersWorkflow.mjs';

function createMockRest({ isAdmin = true, rpcHandlers = {} } = {}) {
  const rpcCalls = [];
  return {
    rpcCalls,
    rpc: async (fnName, params) => {
      rpcCalls.push({ fnName, params });
      if (fnName === 'is_admin') return isAdmin;
      if (fnName === 'current_user_role') return isAdmin ? 'super_admin' : 'student';
      if (rpcHandlers[fnName]) return rpcHandlers[fnName](params);
      throw new Error(`Unexpected RPC ${fnName}`);
    },
  };
}

async function runTests() {
  const baseEnv = {
    VITE_SUPABASE_URL: 'https://example.supabase.co',
    VITE_SUPABASE_ANON_KEY: 'anon-key-placeholder-for-test-only',
  };

  // 1. Non-admin (student / teacher) must be rejected with 403
  await assert.rejects(
    () =>
      handleAdminUsersRequest({
        rest: createMockRest({ isAdmin: false }),
        env: baseEnv,
        body: { action: 'set_active', targetUserId: 'u-1', isActive: false, reason: 'policy' },
        auth: { user: { id: 'teacher-1' } },
      }),
    (err) => err.statusCode === 403 && /exclusive administrator/i.test(err.message),
  );

  // 2. Deactivation without reason must fail cleanly (400)
  await assert.rejects(
    () =>
      handleAdminUsersRequest({
        rest: createMockRest({ isAdmin: true }),
        env: baseEnv,
        body: { action: 'set_active', targetUserId: 'u-2', isActive: false, reason: '   ' },
        auth: { user: { id: 'admin-1' } },
      }),
    (err) => err.statusCode === 400 && /reason is required/i.test(err.message),
  );

  // 3. Permanent deletion must enforce typed DELETE and block self-deletion, while succeeding natively in PostgreSQL without service role key
  await assert.rejects(
    () =>
      handleAdminUsersRequest({
        rest: createMockRest({ isAdmin: true }),
        env: baseEnv,
        body: {
          action: 'delete_user',
          targetUserId: 'u-2',
          confirmText: 'remove',
          reason: 'cleanup',
        },
        auth: { user: { id: 'admin-1' } },
      }),
    (err) => err.statusCode === 400 && /typing DELETE/i.test(err.message),
  );

  await assert.rejects(
    () =>
      handleAdminUsersRequest({
        rest: createMockRest({ isAdmin: true }),
        env: baseEnv,
        body: {
          action: 'delete_user',
          targetUserId: 'admin-1',
          confirmText: 'DELETE',
          reason: 'self test',
        },
        auth: { user: { id: 'admin-1' } },
      }),
    (err) => err.statusCode === 403 && /cannot permanently delete your own/i.test(err.message),
  );

  const nativeDeleteRes = await handleAdminUsersRequest({
    rest: createMockRest({
      isAdmin: true,
      rpcHandlers: {
        admin_purge_user_domain_data: () => ({
          deleted: true,
          target_user_id: 'u-2',
          target_email: 'student2@college.edu',
        }),
      },
    }),
    env: baseEnv,
    body: {
      action: 'delete_user',
      targetUserId: 'u-2',
      confirmText: 'DELETE',
      reason: 'Native PostgreSQL account deletion',
    },
    auth: { user: { id: 'admin-1' } },
  });
  assert.equal(nativeDeleteRes.deleted, true);
  assert.equal(nativeDeleteRes.target_email, 'student2@college.edu');

  // 4. Native PostgreSQL Deactivate, Restore, Reset Password, and Optional Storage Cleanup
  const deactivateRest = createMockRest({
    isAdmin: true,
    rpcHandlers: {
      admin_set_user_active_state: (p) => ({
        user_id: p.p_target_user_id,
        role: 'student',
        is_active: false,
        sessionsRevoked: true,
      }),
    },
  });
  const deactivated = await handleAdminUsersRequest({
    rest: deactivateRest,
    env: baseEnv,
    body: {
      action: 'set_active',
      targetUserId: 'u-2',
      isActive: false,
      reason: 'Policy suspension',
    },
    auth: { user: { id: 'admin-1' } },
  });
  assert.equal(deactivated.is_active, false);
  assert.equal(deactivated.sessionsRevoked, true);

  const resetRest = createMockRest({
    isAdmin: true,
    rpcHandlers: {
      manual_admin_reset_password: (p) => ({
        updated: true,
        target_user_id: p.p_target_user_id,
        sessions_revoked: 1,
      }),
    },
  });
  const resetOut = await handleAdminUsersRequest({
    rest: resetRest,
    env: baseEnv,
    body: {
      action: 'reset_password',
      targetUserId: 'u-2',
      newPassword: 'TempPassword99',
      reason: 'Manual reset',
    },
    auth: { user: { id: 'admin-1' } },
  });
  assert.equal(resetOut.updated, true);
  assert.equal(resetOut.sessions_revoked, 1);

  const originalFetch = globalThis.fetch;
  const fetchCalls = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    fetchCalls.push({ url: u, method: init.method || 'GET', body: init.body || null });

    if (u.endsWith('/storage/v1/bucket')) {
      return new Response(JSON.stringify([{ id: 'materials' }]), { status: 200 });
    }
    if (u.includes('/storage/v1/object/list/materials')) {
      return new Response(
        JSON.stringify([
          { name: 'notes/u2-file.pdf', owner: 'u-2' },
          { name: 'notes/other-file.pdf', owner: 'u-99' },
        ]),
        { status: 200 },
      );
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };

  try {
    const serviceEnv = { ...baseEnv, SUPABASE_SERVICE_ROLE_KEY: 'test-service-secret' };
    const deleteRest = createMockRest({
      isAdmin: true,
      rpcHandlers: {
        admin_purge_user_domain_data: () => ({
          deleted: true,
          target_user_id: 'u-2',
          target_email: 'student2@college.edu',
        }),
      },
    });
    const deleted = await handleAdminUsersRequest({
      rest: deleteRest,
      env: serviceEnv,
      body: {
        action: 'delete_user',
        targetUserId: 'u-2',
        confirmText: 'DELETE',
        reason: 'Permanent removal test',
      },
      auth: { user: { id: 'admin-1' } },
    });
    assert.equal(deleted.deleted, true);
    assert.equal(deleted.storageFilesRemoved, 1);
    assert.ok(
      fetchCalls.some(
        (c) =>
          c.url.endsWith('/storage/v1/object/materials') &&
          c.method === 'DELETE' &&
          c.body.includes('notes/u2-file.pdf') &&
          !c.body.includes('other-file.pdf'),
      ),
    );
  } finally {
    globalThis.fetch = originalFetch;
  }

  // 5. Verify SQL migrations 011, 018, and 019 completeness
  const m011 = fs.readFileSync(
    path.join(process.cwd(), 'supabase', 'migrations', '011_leaderboard_and_analytics.sql'),
    'utf8',
  );
  assert.ok(m011.includes('get_exam_leaderboard'));
  assert.ok(m011.includes('get_performance_analytics'));
  assert.ok(m011.includes('REVOKE ALL ON FUNCTION public.get_exam_leaderboard'));

  const m018 = fs.readFileSync(
    path.join(process.cwd(), 'supabase', 'migrations', '018_admin_user_lifecycle_security.sql'),
    'utf8',
  );
  assert.ok(m018.includes('admin_list_all_users'));
  assert.ok(m018.includes('admin_set_user_active_state'));
  assert.ok(m018.includes('admin_purge_user_domain_data'));

  const m019 = fs.readFileSync(
    path.join(process.cwd(), 'supabase', 'migrations', '019_manual_postgresql_authentication.sql'),
    'utf8',
  );
  assert.ok(m019.includes('manual_admin_reset_password'));
  assert.ok(m019.includes('DELETE FROM public.app_users WHERE id = p_target_user_id'));

  console.log('Admin Lifecycle & User Security Verification Tests: ALL 5 TEST SUITES PASSED.');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
