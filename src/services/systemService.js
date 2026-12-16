import { getSupabaseConfigStatus, supabase } from '@/lib/supabaseClient';

/**
 * Verifies live connectivity to Supabase and confirms Phase 2 PostgreSQL schema readiness.
 * Never fabricates fallback data when .env is missing or the database is unreachable.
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
      message: 'Create a .env file with VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY.',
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
      message: error.message || 'Connected to Supabase, but schema health check failed.',
    };
  }

  return {
    configured: true,
    connected: true,
    schemaReady: Boolean(data?.schema_ready),
    tablesFound: Number(data?.tables_found ?? 0),
    expectedTables: Number(data?.expected_tables ?? 11),
    quizSetCount: Number(data?.quiz_set_count ?? 0),
    checkedAt: data?.checked_at ?? null,
    host: configStatus.maskedHost,
    message: data?.schema_ready
      ? `Verified ${data.tables_found}/${data.expected_tables} database tables and ${data.quiz_set_count} quiz sets.`
      : `Found ${data?.tables_found ?? 0}/${data?.expected_tables ?? 11} tables. Run all Phase 2 SQL migrations.`,
  };
}

/**
 * Executes the PostgreSQL security self-audit RPC (Staff only).
 */
export async function runStaffSecurityAudit() {
  if (!supabase) {
    throw new Error('Supabase client is not configured.');
  }

  const { data, error } = await supabase.rpc('admin_run_security_audit');
  if (error) {
    throw new Error(error.message || 'Unable to execute database security audit.');
  }

  return data;
}
