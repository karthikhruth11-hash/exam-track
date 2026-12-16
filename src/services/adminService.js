import { supabase } from '@/lib/supabaseClient';

function ensureSupabaseClient() {
  if (!supabase) {
    throw new Error('Supabase client is not configured.');
  }
  return supabase;
}

function sanitizeSearchTerm(raw) {
  return String(raw || '')
    .trim()
    .replace(/[,()%*\\]/g, '');
}

/**
 * Loads live PostgreSQL counts for the Admin Overview dashboard.
 */
export async function fetchAdminOverview() {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('admin_get_dashboard_overview');

  if (error) {
    throw new Error(error.message || 'Unable to load admin dashboard overview.');
  }

  return data;
}

/**
 * Fetches registered students filtered by name/roll number search and verification status.
 */
export async function fetchStudents({ search = '', statusFilter = 'all' } = {}) {
  const client = ensureSupabaseClient();

  let query = client
    .from('students')
    .select(
      'id, user_id, roll_number, full_name, email, status, status_reason, verified_by, verified_at, created_at, updated_at',
    )
    .order('created_at', { ascending: false });

  if (statusFilter && statusFilter !== 'all') {
    query = query.eq('status', statusFilter);
  }

  const cleanSearch = sanitizeSearchTerm(search);
  if (cleanSearch) {
    query = query.or(`full_name.ilike.%${cleanSearch}%,roll_number.ilike.%${cleanSearch}%`);
  }

  const { data, error } = await query;
  if (error) {
    throw new Error(error.message || 'Failed to load student registrations.');
  }

  return data || [];
}

/**
 * Updates a student's verification status (approve, reject, suspend, reactivate) via audited RPC.
 */
export async function updateStudentVerificationStatus({ studentId, newStatus, reason = '' }) {
  const client = ensureSupabaseClient();

  const { data, error } = await client.rpc('admin_update_student_status', {
    p_student_id: studentId,
    p_new_status: newStatus,
    p_reason: reason.trim() || null,
  });

  if (error) {
    throw new Error(error.message || 'Failed to update student verification status.');
  }

  return data;
}

/**
 * Loads audit trail entries for a specific student record.
 */
export async function fetchStudentAuditHistory(studentId) {
  const client = ensureSupabaseClient();
  const { data, error } = await client
    .from('audit_logs')
    .select('id, actor_role, action, old_values, new_values, reason, created_at')
    .eq('target_table', 'students')
    .eq('target_id', studentId)
    .order('created_at', { ascending: false });

  if (error) {
    throw new Error(error.message || 'Failed to load student audit history.');
  }

  return data || [];
}

/**
 * Loads recent administrative audit events for the Overview feed.
 */
export async function fetchRecentAuditLogs(limit = 8) {
  const client = ensureSupabaseClient();
  const { data, error } = await client
    .from('audit_logs')
    .select('id, actor_role, action, target_table, new_values, reason, created_at')
    .order('created_at', { ascending: false })
    .limit(limit);

  if (error) {
    throw new Error(error.message || 'Failed to load recent audit logs.');
  }

  return data || [];
}

/**
 * Lists authorized staff accounts (accessible only by primary administrator).
 */
export async function fetchAuthorizedStaff() {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('super_admin_list_staff');

  if (error) {
    throw new Error(error.message || 'Unable to load authorized staff list.');
  }

  return data || [];
}

/**
 * Grants or revokes admin/teacher role for an existing Auth user (primary administrator only).
 */
export async function updateStaffAccessRole({ email, role }) {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('super_admin_set_staff_role', {
    p_email: String(email || '').trim().toLowerCase(),
    p_role: role,
  });

  if (error) {
    throw new Error(error.message || 'Unable to update staff access.');
  }

  return data;
}

/**
 * Lists faculty/admin registration requests (primary administrator only).
 */
export async function fetchStaffRequests() {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('super_admin_list_staff_requests');

  if (error) {
    throw new Error(error.message || 'Unable to load faculty/admin registration requests.');
  }

  return data || [];
}

/**
 * Approves, rejects, or suspends a faculty/admin registration request (primary administrator only).
 */
export async function reviewStaffRequest({
  staffId,
  newStatus,
  assignedRole = 'teacher',
  reason = '',
}) {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('super_admin_review_staff_request', {
    p_staff_id: staffId,
    p_new_status: newStatus,
    p_assigned_role: assignedRole,
    p_reason: reason.trim() || null,
  });

  if (error) {
    throw new Error(error.message || 'Unable to review faculty/admin registration.');
  }

  return data;
}

/**
 * Loads live Question Bank readiness and recent examination breakdowns for Admin Overview.
 */
export async function fetchAdminDashboardSnapshot() {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('admin_get_dashboard_snapshot');

  if (error) {
    throw new Error(error.message || 'Unable to load dashboard snapshot.');
  }

  return {
    quizSets: Array.isArray(data?.quiz_sets) ? data.quiz_sets : [],
    recentExams: Array.isArray(data?.recent_exams) ? data.recent_exams : [],
  };
}

/**
 * Loads individual examination & attempt history for a specific student (Staff only).
 */
export async function fetchStudentExamHistory(studentId) {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('admin_get_student_exam_history', {
    p_student_id: studentId,
  });

  if (error) {
    throw new Error(error.message || 'Unable to load student examination history.');
  }

  return data || [];
}
