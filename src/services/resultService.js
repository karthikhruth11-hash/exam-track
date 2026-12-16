import { supabase } from '@/lib/supabaseClient';

function ensureSupabaseClient() {
  if (!supabase) {
    throw new Error('Supabase client is not configured.');
  }
  return supabase;
}

/**
 * Loads all assigned students and evaluated results for an examination schedule (Staff only).
 */
export async function fetchAdminExamResults(examScheduleId) {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('admin_get_exam_results', {
    p_exam_schedule_id: examScheduleId,
  });

  if (error) {
    throw new Error(error.message || 'Unable to load examination results.');
  }

  return data || [];
}

/**
 * Loads detailed question-by-question answers for a submitted student attempt (Staff only).
 */
export async function inspectAttemptAnswers(attemptId) {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('admin_inspect_attempt_answers', {
    p_attempt_id: attemptId,
  });

  if (error) {
    throw new Error(error.message || 'Unable to inspect student answers.');
  }

  return data || [];
}

/**
 * Approves, publishes, or unpublishes one or more evaluated results (Staff only).
 */
export async function updateResultPublication({ resultIds, action, notes = '' }) {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('admin_update_result_publication', {
    p_result_ids: resultIds,
    p_action: action,
    p_notes: notes.trim() || null,
  });

  if (error) {
    throw new Error(error.message || 'Unable to update result publication status.');
  }

  return data;
}

/**
 * Applies an audited mark correction to an evaluated result (Staff only).
 */
export async function correctExamResult({ examResultId, newMarks, reason }) {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('admin_correct_exam_result', {
    p_exam_result_id: examResultId,
    p_new_marks: Number(newMarks),
    p_reason: reason,
  });

  if (error) {
    throw new Error(error.message || 'Unable to apply result correction.');
  }

  return data;
}

/**
 * Loads ONLY results explicitly marked Published for the signed-in student.
 */
export async function fetchStudentPublishedResults() {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('student_get_published_results');

  if (error) {
    throw new Error(error.message || 'Unable to load published results.');
  }

  return data || [];
}

/**
 * Loads question-by-question answer review for a student's own published result.
 */
export async function fetchStudentPublishedResultDetail(examResultId) {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('student_get_published_result_detail', {
    p_exam_result_id: examResultId,
  });

  if (error) {
    throw new Error(error.message || 'Unable to load published result breakdown.');
  }

  return data || [];
}

/**
 * Loads the signed-in approved student's complete quiz history (marks null unless Published).
 */
export async function fetchStudentQuizHistory() {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('student_get_quiz_history');

  if (error) {
    throw new Error(error.message || 'Unable to load quiz history.');
  }

  return data || [];
}
