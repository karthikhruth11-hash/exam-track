import { getSupabaseConfigStatus, supabase } from '@/lib/supabaseClient';

/**
 * Verifies live connectivity to the Backend Database API and confirms schema readiness.
 */
export async function checkDatabaseConnection() {
  const configStatus = getSupabaseConfigStatus();

  if (!configStatus.isConfigured || !supabase) {
    return {
      configured: false,
      connected: false,
      schemaReady: false,
      tablesFound: 0,
      expectedTables: 11,
      quizSetCount: 0,
      host: configStatus.maskedHost,
      message: 'Database API client is not initialized.',
    };
  }

  const { data, error } = await supabase.rpc('verify_database_health');

  if (error) {
    return {
      configured: true,
      connected: false,
      schemaReady: false,
      tablesFound: 0,
      expectedTables: 11,
      quizSetCount: 0,
      host: configStatus.maskedHost,
      message:
        error.message ||
        'Backend API server is unreachable. Verify /api deployment or start locally with "npm run dev".',
    };
  }

  const engineLabel = data?.engine === 'vercel-neon-postgres' ? 'Vercel PostgreSQL' : 'SQLite';

  return {
    configured: true,
    connected: true,
    schemaReady: Boolean(data?.schema_ready),
    tablesFound: Number(data?.tables_found ?? 0),
    expectedTables: Number(data?.expected_tables ?? 11),
    quizSetCount: Number(data?.quiz_set_count ?? 0),
    engine: data?.engine ?? null,
    checkedAt: data?.checked_at ?? null,
    host: configStatus.maskedHost,
    message: data?.schema_ready
      ? `Verified ${data.tables_found}/${data.expected_tables} ${engineLabel} tables and ${data.quiz_set_count} question sets.`
      : `Found ${data?.tables_found ?? 0}/${data?.expected_tables ?? 11} tables in ${engineLabel} database.`,
  };
}

/**
 * Executes the local database security self-audit RPC (Staff only).
 */
export async function runStaffSecurityAudit() {
  if (!supabase) {
    throw new Error('Local database client is not initialized.');
  }

  const { data, error } = await supabase.rpc('admin_run_security_audit');
  if (error) {
    throw new Error(error.message || 'Unable to execute database security audit.');
  }

  return data;
}
