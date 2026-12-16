import { supabase } from '@/lib/supabaseClient';

function ensureSupabaseClient() {
  if (!supabase) {
    throw new Error('Supabase client is not configured.');
  }
  return supabase;
}

/**
 * Loads examination schedules available for analytics & leaderboard filtering.
 */
export async function fetchAnalyticsExamSchedules() {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('get_analytics_exam_schedules');

  if (error) {
    throw new Error(error.message || 'Unable to load examination schedules for analytics.');
  }

  return data || [];
}

/**
 * Fetches published leaderboard rows for Overall, Set A, Set B, or Set C.
 * Sorted descending by score with earliest submitted_at as tie-breaker; no email addresses returned.
 */
export async function fetchExamLeaderboard({ examScheduleId = null, quizSetCode = 'ALL' } = {}) {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('get_exam_leaderboard', {
    p_exam_schedule_id: examScheduleId || null,
    p_quiz_set_code: quizSetCode || 'ALL',
  });

  if (error) {
    throw new Error(error.message || 'Unable to load leaderboard.');
  }

  return data || [];
}

/**
 * Fetches overall, set-wise, accuracy, distribution, trend, and individual analytics.
 */
export async function fetchPerformanceAnalytics({
  examScheduleId = null,
  includeUnpublished = false,
} = {}) {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('get_performance_analytics', {
    p_exam_schedule_id: examScheduleId || null,
    p_include_unpublished: Boolean(includeUnpublished),
  });

  if (error) {
    throw new Error(error.message || 'Unable to load performance analytics.');
  }

  return {
    summary: data?.summary || {},
    setWise: Array.isArray(data?.set_wise) ? data.set_wise : [],
    scoreDistribution: Array.isArray(data?.score_distribution) ? data.score_distribution : [],
    examTrend: Array.isArray(data?.exam_trend) ? data.exam_trend : [],
    individualSummary: data?.individual_summary || null,
    individualHistory: Array.isArray(data?.individual_history) ? data.individual_history : [],
    studentPerformances: Array.isArray(data?.student_performances) ? data.student_performances : [],
  };
}
