import { supabase } from '@/lib/supabaseClient';

function ensureSupabaseClient() {
  if (!supabase) {
    throw new Error('Supabase client is not configured.');
  }
  return supabase;
}

/**
 * Loads all scheduled examinations with assignment counts (Staff only).
 */
export async function fetchExamSchedules() {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('admin_list_exam_schedules');

  if (error) {
    throw new Error(error.message || 'Failed to load examination schedules.');
  }

  return data || [];
}

/**
 * Creates a new examination schedule (Staff only).
 */
export async function createExamSchedule({
  title,
  description = '',
  defaultQuizSetId = null,
  examDate,
  startsAt,
  endsAt,
  durationMinutes = 30,
  totalQuestions = 20,
  totalMarks = 20,
  isAvailable = false,
}) {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('admin_create_exam_schedule', {
    p_title: title,
    p_description: description || null,
    p_default_quiz_set_id: defaultQuizSetId || null,
    p_exam_date: examDate,
    p_starts_at: startsAt,
    p_ends_at: endsAt,
    p_duration_minutes: Number(durationMinutes),
    p_total_questions: Number(totalQuestions),
    p_total_marks: Number(totalMarks),
    p_is_available: Boolean(isAvailable),
  });

  if (error) {
    throw new Error(error.message || 'Unable to create examination schedule.');
  }

  return data;
}

/**
 * Toggles whether an examination schedule is visible/open to assigned students (Staff only).
 */
export async function toggleExamAvailability(examScheduleId, isAvailable) {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('admin_toggle_exam_availability', {
    p_exam_schedule_id: examScheduleId,
    p_is_available: Boolean(isAvailable),
  });

  if (error) {
    throw new Error(error.message || 'Unable to toggle examination availability.');
  }

  return data;
}

/**
 * Fetches all approved students and their assigned question set for an examination (Staff only).
 */
export async function fetchExamAssignments(examScheduleId) {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('admin_get_exam_assignments', {
    p_exam_schedule_id: examScheduleId,
  });

  if (error) {
    throw new Error(error.message || 'Failed to load student paper assignments.');
  }

  return data || [];
}

/**
 * Assigns or reassigns Set A, B, or C to an individual approved student (Staff only).
 */
export async function assignStudentPaper({
  examScheduleId,
  studentId,
  quizSetId,
  overrideLocked = false,
  reason = '',
}) {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('admin_assign_student_paper', {
    p_exam_schedule_id: examScheduleId,
    p_student_id: studentId,
    p_quiz_set_id: quizSetId,
    p_override_locked: Boolean(overrideLocked),
    p_reason: reason.trim() || null,
  });

  if (error) {
    throw new Error(error.message || 'Unable to assign question paper.');
  }

  return data;
}

/**
 * Bulk-assigns question sets across multiple approved students atomically (Staff only).
 */
export async function bulkAssignPapers({
  examScheduleId,
  assignments,
  overrideLocked = false,
  reason = '',
}) {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('admin_bulk_assign_papers', {
    p_exam_schedule_id: examScheduleId,
    p_assignments: assignments,
    p_override_locked: Boolean(overrideLocked),
    p_reason: reason.trim() || null,
  });

  if (error) {
    throw new Error(error.message || 'Bulk paper assignment failed.');
  }

  return data;
}

/**
 * Fetches audited assignment & reassignment history for an examination schedule (Staff only).
 */
export async function fetchAssignmentHistory(examScheduleId = null) {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('admin_get_assignment_history', {
    p_exam_schedule_id: examScheduleId || null,
  });

  if (error) {
    throw new Error(error.message || 'Unable to load assignment history.');
  }

  return data || [];
}

/**
 * Fetches only the signed-in approved student's assigned examinations (no questions/answers).
 */
export async function fetchStudentAssignedExams() {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('student_get_assigned_examinations');

  if (error) {
    throw new Error(error.message || 'Unable to load assigned examinations.');
  }

  return data || [];
}

/**
 * Updates an existing examination schedule (Staff only).
 */
export async function updateExamSchedule({
  examScheduleId,
  title,
  description = '',
  defaultQuizSetId = null,
  examDate,
  startsAt,
  endsAt,
  durationMinutes = 30,
  totalQuestions = 20,
  totalMarks = 20,
  isAvailable = false,
}) {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('admin_update_exam_schedule', {
    p_exam_schedule_id: examScheduleId,
    p_title: title,
    p_description: description || null,
    p_default_quiz_set_id: defaultQuizSetId || null,
    p_exam_date: examDate,
    p_starts_at: startsAt,
    p_ends_at: endsAt,
    p_duration_minutes: Number(durationMinutes),
    p_total_questions: Number(totalQuestions),
    p_total_marks: Number(totalMarks),
    p_is_available: Boolean(isAvailable),
  });

  if (error) {
    throw new Error(error.message || 'Unable to update examination schedule.');
  }

  return data;
}

/**
 * Loads live student attempt progress and submission monitor for a scheduled exam (Staff only).
 */
export async function fetchExamMonitor(examScheduleId) {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('admin_get_exam_monitor', {
    p_exam_schedule_id: examScheduleId,
  });

  if (error) {
    throw new Error(error.message || 'Unable to load examination monitor.');
  }

  return data || [];
}

/**
 * Closes any active attempts whose server deadline has passed (Staff only).
 */
export async function closeExpiredAttempts(examScheduleId) {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('admin_close_expired_attempts', {
    p_exam_schedule_id: examScheduleId,
  });

  if (error) {
    throw new Error(error.message || 'Unable to sweep expired attempts.');
  }

  return Number(data ?? 0);
}

/**
 * Authorizes one additional examination attempt for a student assignment (Admin only).
 */
export async function authorizeExtraAttempt({ assignmentId, reason }) {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('admin_authorize_extra_attempt', {
    p_assignment_id: assignmentId,
    p_reason: reason,
  });

  if (error) {
    throw new Error(error.message || 'Unable to authorize extra attempt.');
  }

  return data;
}
