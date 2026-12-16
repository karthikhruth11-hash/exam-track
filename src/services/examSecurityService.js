import { supabase } from '@/lib/supabaseClient';

function ensureSupabaseClient() {
  if (!supabase) {
    throw new Error('Supabase client is not configured.');
  }
  return supabase;
}

export function isMissingSecurityMigrationError(err) {
  const msg = String(err?.message || err || '');
  return (
    /could not find the function|does not exist|schema cache|exam_security_/i.test(msg)
  );
}

/**
 * Initializes or resumes server-authoritative exam security session (survives page refresh).
 */
export async function initExamSecuritySession({ attemptId, clientToken }) {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('student_init_exam_security_session', {
    p_attempt_id: attemptId,
    p_client_token: clientToken || null,
  });

  if (error) {
    throw new Error(error.message || 'Unable to initialize examination security session.');
  }

  return data;
}

/**
 * Records a deduplicated security event on the server, saving latest answers before any auto-termination.
 */
export async function recordExamSecurityEvent({
  attemptId,
  eventType,
  eventKey,
  details = {},
  clientToken = null,
  pendingAnswers = [],
}) {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('student_record_exam_security_event', {
    p_attempt_id: attemptId,
    p_event_type: eventType,
    p_event_key: eventKey,
    p_details: details || {},
    p_client_token: clientToken || null,
    p_pending_answers: pendingAnswers || [],
  });

  if (error) {
    throw new Error(error.message || 'Unable to record examination security event.');
  }

  return data;
}

/**
 * Atomically flushes queued offline answers and queued offline security events on reconnect.
 */
export async function syncExamSecurityEvents({
  attemptId,
  events = [],
  pendingAnswers = [],
  clientToken = null,
}) {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('student_sync_exam_security_events', {
    p_attempt_id: attemptId,
    p_events: events || [],
    p_pending_answers: pendingAnswers || [],
    p_client_token: clientToken || null,
  });

  if (error) {
    throw new Error(error.message || 'Unable to synchronize security events.');
  }

  return data;
}

/**
 * Checks whether an assignment's latest attempt was terminated by the security protocol.
 */
export async function fetchAssignmentSecurityLock(assignmentId) {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('student_get_assignment_security_lock', {
    p_assignment_id: assignmentId,
  });

  if (error) {
    if (isMissingSecurityMigrationError(error)) {
      return { is_terminated: false, migrationMissing: true };
    }
    throw new Error(error.message || 'Unable to check security lock status.');
  }

  return data || { is_terminated: false };
}

/**
 * Staff: Fetch real-time security monitoring KPIs across active and completed attempts.
 */
export async function fetchAdminSecurityOverview(examScheduleId = null) {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('admin_get_security_overview', {
    p_exam_schedule_id: examScheduleId || null,
  });

  if (error) {
    throw new Error(error.message || 'Unable to load examination security overview.');
  }

  return data || {};
}

/**
 * Staff: Fetch filtered candidate security monitor rows with violation counts and termination reasons.
 */
export async function fetchAdminSecurityMonitorRows({
  examScheduleId = null,
  statusFilter = 'all',
  search = '',
} = {}) {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('admin_get_security_monitor_rows', {
    p_exam_schedule_id: examScheduleId || null,
    p_status_filter: statusFilter || 'all',
    p_search: search || null,
  });

  if (error) {
    throw new Error(error.message || 'Unable to load candidate security monitoring rows.');
  }

  return data || [];
}

/**
 * Staff: Fetch chronological security event history for one attempt.
 */
export async function fetchAdminAttemptSecurityEvents(attemptId) {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('admin_get_attempt_security_events', {
    p_attempt_id: attemptId,
  });

  if (error) {
    throw new Error(error.message || 'Unable to load attempt security timeline.');
  }

  return data || [];
}

/**
 * Staff: Read configurable security policy for a given examination schedule.
 */
export async function fetchExamSecurityPolicy(examScheduleId) {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('admin_get_exam_security_policy', {
    p_exam_schedule_id: examScheduleId,
  });

  if (error) {
    throw new Error(error.message || 'Unable to load exam security policy.');
  }

  return data;
}

/**
 * Admin-only: Configure fullscreen exit thresholds and guard settings per examination.
 */
export async function saveAdminExamSecurityPolicy({
  examScheduleId,
  maxTabViolations = 2,
  maxFullscreenViolations = 2,
  requireFullscreen = true,
  enableDevtoolsGuard = true,
}) {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('admin_upsert_exam_security_policy', {
    p_exam_schedule_id: examScheduleId,
    p_max_tab_violations: Number(maxTabViolations),
    p_max_fullscreen_violations: Number(maxFullscreenViolations),
    p_require_fullscreen: Boolean(requireFullscreen),
    p_enable_devtools_guard: Boolean(enableDevtoolsGuard),
  });

  if (error) {
    throw new Error(error.message || 'Unable to save examination security policy.');
  }

  return data;
}

/**
 * Verifies on PostgreSQL that a question mutation targets a valid question inside this attempt.
 */
export async function verifyQuestionAccessOnServer({ attemptId, questionId }) {
  const client = ensureSupabaseClient();
  const { error } = await client.rpc('student_verify_question_access', {
    p_attempt_id: attemptId,
    p_question_id: questionId,
  });

  if (error) {
    if (isMissingSecurityMigrationError(error)) {
      return { valid: true, migrationMissing: true };
    }
    return { valid: false, reason: error.message || 'Unauthorized question access detected.' };
  }

  return { valid: true };
}

/**
 * Triggers server-side AI Behavioral Security Analysis (/api/ai-security-analyzer)
 * strictly for administrator support (never alters exam status or accuses candidates automatically).
 */
export async function analyzeAttemptBehaviorOnServer({ attemptId, includeAiNarrative = true }) {
  const client = ensureSupabaseClient();
  const { data: sessionData } = await client.auth.getSession();
  const token = sessionData?.session?.access_token;
  if (!token) {
    throw new Error('Administrator authentication token is required.');
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 35000);

  try {
    const res = await fetch('/api/ai-security-analyzer', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ attemptId, includeAiNarrative }),
      signal: controller.signal,
    });
    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      const json = await res.json();
      if (!res.ok || json?.ok === false) {
        throw new Error(json?.error || `Security AI Analyzer returned HTTP ${res.status}.`);
      }
      return json?.data ?? json;
    }
    throw new Error(`Security AI Analyzer endpoint returned HTTP ${res.status}.`);
  } finally {
    clearTimeout(timeoutId);
  }
}
