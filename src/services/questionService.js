import { supabase } from '@/lib/supabaseClient';

function ensureSupabaseClient() {
  if (!supabase) {
    throw new Error('Supabase client is not configured.');
  }
  return supabase;
}

/**
 * Loads all question sets along with live total and active question counts (Staff only).
 */
export async function fetchQuizSetsWithCounts() {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('admin_get_quiz_sets_with_counts');

  if (error) {
    throw new Error(error.message || 'Failed to load question sets.');
  }

  return (data || []).map((row) => ({
    ...row,
    question_count: Number(row.question_count ?? 0),
    active_question_count: Number(row.active_question_count ?? 0),
  }));
}

/**
 * Creates a new question paper set (Staff only).
 */
export async function createQuizSet({ code, title, description = '', totalQuestions = 20 }) {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('admin_create_quiz_set', {
    p_code: code,
    p_title: title,
    p_description: description || null,
    p_total_questions: Number(totalQuestions) || 20,
  });

  if (error) {
    throw new Error(error.message || 'Unable to create question set.');
  }

  return data;
}

/**
 * Activates or deactivates a question paper set (Staff only).
 */
export async function toggleQuizSetActive(quizSetId, isActive) {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('admin_toggle_quiz_set_active', {
    p_quiz_set_id: quizSetId,
    p_is_active: Boolean(isActive),
  });

  if (error) {
    throw new Error(error.message || 'Unable to update question set status.');
  }

  return data;
}

/**
 * Loads all questions belonging to a specific question set (Staff only via RLS).
 */
export async function fetchQuestionsForSet(quizSetId) {
  const client = ensureSupabaseClient();
  const { data, error } = await client
    .from('questions')
    .select(
      'id, quiz_set_id, question_number, question_text, option_a, option_b, option_c, option_d, correct_option, explanation, is_active, created_at, updated_at',
    )
    .eq('quiz_set_id', quizSetId)
    .order('question_number', { ascending: true, nullsFirst: false })
    .order('created_at', { ascending: true });

  if (error) {
    throw new Error(error.message || 'Failed to load questions for this set.');
  }

  return data || [];
}

/**
 * Adds or updates a single MCQ question in a question set (Staff only).
 */
export async function saveQuestion({
  quizSetId,
  questionId = null,
  questionNumber = null,
  questionText,
  optionA,
  optionB,
  optionC,
  optionD,
  correctOption,
  explanation = '',
  isActive = true,
}) {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('admin_save_question', {
    p_quiz_set_id: quizSetId,
    p_question_id: questionId,
    p_question_number: questionNumber ? Number(questionNumber) : null,
    p_question_text: questionText,
    p_option_a: optionA,
    p_option_b: optionB,
    p_option_c: optionC,
    p_option_d: optionD,
    p_correct_option: correctOption,
    p_explanation: explanation || null,
    p_is_active: Boolean(isActive),
  });

  if (error) {
    throw new Error(error.message || 'Unable to save question.');
  }

  return data;
}

/**
 * Bulk-imports parsed CSV questions atomically into a question set (Staff only).
 */
export async function bulkImportQuestions({ quizSetId, questions, replaceExisting = false }) {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('admin_bulk_import_questions', {
    p_quiz_set_id: quizSetId,
    p_questions: questions,
    p_replace_existing: Boolean(replaceExisting),
  });

  if (error) {
    throw new Error(error.message || 'CSV import failed.');
  }

  return data;
}

/**
 * Deletes an unused question from a question set (Staff only).
 */
export async function deleteQuestion(questionId) {
  const client = ensureSupabaseClient();
  const { error } = await client.rpc('admin_delete_question', {
    p_question_id: questionId,
  });

  if (error) {
    throw new Error(error.message || 'Unable to delete question.');
  }
}
