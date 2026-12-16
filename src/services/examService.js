import { supabase } from '@/lib/supabaseClient';

function ensureSupabaseClient() {
  if (!supabase) {
    throw new Error('Supabase client is not configured.');
  }
  return supabase;
}

/**
 * Starts a new server-randomized attempt or resumes an active attempt with preserved order.
 */
export async function startOrResumeExam(assignmentId) {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('student_start_or_resume_exam', {
    p_assignment_id: assignmentId,
  });

  if (error) {
    throw new Error(error.message || 'Unable to start examination session.');
  }

  return data;
}

/**
 * Persists a student's selected option and review status to PostgreSQL.
 */
export async function saveExamAnswer({
  attemptId,
  questionId,
  selectedOption = null,
  isMarkedForReview = false,
}) {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('student_save_answer', {
    p_attempt_id: attemptId,
    p_question_id: questionId,
    p_selected_option: selectedOption || null,
    p_is_marked_for_review: Boolean(isMarkedForReview),
  });

  if (error) {
    throw new Error(error.message || 'Unable to save answer.');
  }

  return data;
}

/**
 * Submits the active examination attempt on the server.
 */
export async function submitExamAttempt({ attemptId, isAutoSubmit = false }) {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('student_submit_exam_attempt', {
    p_attempt_id: attemptId,
    p_is_auto_submit: Boolean(isAutoSubmit),
  });

  if (error) {
    throw new Error(error.message || 'Unable to submit examination.');
  }

  return data;
}

/**
 * Batch-syncs locally queued answers to PostgreSQL after network recovery.
 */
export async function syncExamAnswersBatch({ attemptId, answers }) {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('student_sync_exam_answers', {
    p_attempt_id: attemptId,
    p_answers: answers,
  });

  if (error) {
    throw new Error(error.message || 'Unable to sync queued answers.');
  }

  return data;
}

/**
 * Fetches authoritative server time and checks whether the attempt has expired.
 */
export async function checkExamServerTimer(attemptId) {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('student_check_exam_timer', {
    p_attempt_id: attemptId,
  });

  if (error) {
    throw new Error(error.message || 'Unable to verify server timer.');
  }

  return data;
}
