/**
 * Dual-dialect (Vercel Neon Postgres + SQLite) Dynamic Exam Security (Phase 1 & Phase 2)
 * and AI Quiz/Mentor database handlers.
 */
import {
  createHttpError,
  requireAdmin,
  requireApprovedStudent,
  requireStaff,
  writeAuditLog,
} from './authRepo.mjs';
import { evaluateAttemptInternal } from './examWorkflowRepo.mjs';
import {
  generateUuid,
  hydrateRow,
  hydrateRows,
  nowIso,
  parseJsonSafe,
  runInTransaction,
} from './sqliteDb.mjs';

const TAB_STRIKE_EVENTS = new Set([
  'tab_switch',
  'window_blur',
  'visibility_hidden',
  'window_minimize',
]);

async function checkAndBumpRateLimit(db, scopeKey, windowSeconds = 10, maxRequests = 40) {
  const ts = nowIso();
  const existing = await db.get(
    'SELECT * FROM exam_security_rate_limits WHERE scope_key = ? LIMIT 1',
    scopeKey,
  );
  if (!existing) {
    await db.run(
      `INSERT INTO exam_security_rate_limits (id, scope_key, window_start, request_count, updated_at)
       VALUES (?, ?, ?, 1, ?)
       ON CONFLICT (scope_key) DO NOTHING`,
      generateUuid(),
      scopeKey,
      ts,
      ts,
    );
    return true;
  }

  const elapsedSec = (Date.now() - Date.parse(existing.window_start)) / 1000;
  if (elapsedSec > windowSeconds) {
    await db.run(
      'UPDATE exam_security_rate_limits SET window_start = ?, request_count = 1, updated_at = ? WHERE scope_key = ?',
      ts,
      ts,
      scopeKey,
    );
    return true;
  }

  const nextCount = Number(existing.request_count || 0) + 1;
  await db.run(
    'UPDATE exam_security_rate_limits SET request_count = ?, updated_at = ? WHERE scope_key = ?',
    nextCount,
    ts,
    scopeKey,
  );
  return nextCount <= maxRequests;
}

async function emitSecurityAlertInternal(
  db,
  { scheduleId, attemptId, studentId, alertType, severity, title, message, dedupeKey, metadata = {} },
) {
  const ts = nowIso();
  await db.run(
    `INSERT INTO exam_security_alerts
     (id, exam_schedule_id, attempt_id, student_id, alert_type, severity, title, message,
      alert_dedupe_key, status, metadata, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'unread', ?, ?, ?)
     ON CONFLICT (alert_dedupe_key) DO NOTHING`,
    generateUuid(),
    scheduleId || null,
    attemptId || null,
    studentId || null,
    alertType,
    severity || 'warning',
    title,
    message,
    dedupeKey,
    JSON.stringify(metadata || {}),
    ts,
    ts,
  );
}

async function getEffectivePolicy(db, scheduleId) {
  const row = hydrateRow(
    await db.get('SELECT * FROM exam_security_policies WHERE exam_schedule_id = ? LIMIT 1', scheduleId),
  );
  return {
    exam_schedule_id: scheduleId,
    max_tab_violations: row?.max_tab_violations ?? 2,
    max_fullscreen_violations: row?.max_fullscreen_violations ?? 2,
    require_fullscreen: row?.require_fullscreen ?? true,
    enable_devtools_guard: row?.enable_devtools_guard ?? true,
    allow_navigation_restrictions: row?.allow_navigation_restrictions ?? true,
    allow_clipboard_restrictions: row?.allow_clipboard_restrictions ?? true,
    session_idle_timeout_minutes: row?.session_idle_timeout_minutes ?? 15,
    network_grace_period_seconds: row?.network_grace_period_seconds ?? 120,
    auto_submit_on_violation: row?.auto_submit_on_violation ?? true,
    suspicious_activity_threshold: row?.suspicious_activity_threshold ?? 4,
    retention_days: row?.retention_days ?? 180,
  };
}

function serializeSecurityState(session, attempt, policy, duplicateIgnored = false) {
  return {
    session_id: session.id,
    session_signature: session.session_signature,
    session_expires_at: session.session_expires_at,
    attempt_id: session.attempt_id,
    attempt_status: attempt.status,
    submitted_at: attempt.submitted_at,
    max_tab_violations: session.max_tab_violations,
    max_fullscreen_violations: session.max_fullscreen_violations,
    tab_violation_count: session.tab_violation_count,
    fullscreen_violation_count: session.fullscreen_violation_count,
    total_violation_count: session.total_violation_count,
    network_interruptions_count: session.network_interruptions_count,
    concurrent_block_count: session.concurrent_block_count,
    tamper_attempt_count: session.tamper_attempt_count,
    warning_stage: session.warning_stage,
    security_status: session.security_status,
    is_terminated: Boolean(session.is_terminated),
    termination_reason: session.termination_reason,
    terminated_at: session.terminated_at,
    require_fullscreen: Boolean(policy.require_fullscreen),
    enable_devtools_guard: Boolean(policy.enable_devtools_guard),
    allow_navigation_restrictions: Boolean(policy.allow_navigation_restrictions),
    allow_clipboard_restrictions: Boolean(policy.allow_clipboard_restrictions),
    session_idle_timeout_minutes: policy.session_idle_timeout_minutes,
    network_grace_period_seconds: policy.network_grace_period_seconds,
    ai_risk_level: session.ai_risk_level,
    ai_risk_score: session.ai_risk_score,
    locked: attempt.status !== 'in_progress' || Boolean(session.is_terminated),
    duplicate_ignored: duplicateIgnored,
    server_now: nowIso(),
  };
}

async function flushPendingAnswers(db, attempt, pendingAnswers = []) {
  if (!Array.isArray(pendingAnswers) || pendingAnswers.length === 0) return;
  if (attempt.status !== 'in_progress' || Date.now() > Date.parse(attempt.deadline_at)) return;

  const validQIds = new Set(parseJsonSafe(attempt.question_order, []).map((q) => q.question_id));
  const ts = nowIso();
  const upsertSql = `INSERT INTO student_answers
     (id, attempt_id, question_id, selected_option, is_marked_for_review, answered_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (attempt_id, question_id) DO UPDATE SET
       selected_option = excluded.selected_option,
       is_marked_for_review = excluded.is_marked_for_review,
       answered_at = excluded.answered_at,
       updated_at = excluded.updated_at`;

  for (const item of pendingAnswers) {
    const qId = String(item?.question_id || '').trim();
    if (!validQIds.has(qId)) continue;
    const opt = item?.selected_option ? String(item.selected_option).trim().toUpperCase() : null;
    if (opt !== null && !['A', 'B', 'C', 'D'].includes(opt)) continue;
    await db.run(
      upsertSql,
      generateUuid(),
      attempt.id,
      qId,
      opt,
      item?.is_marked_for_review ? 1 : 0,
      ts,
      ts,
      ts,
    );
  }
}

async function processSecurityEventInternal(
  db,
  sessionRow,
  attemptRow,
  policy,
  { eventType, eventKey, details = {}, occurredAt = null },
) {
  if (attemptRow.status !== 'in_progress' || sessionRow.is_terminated) {
    return { updatedSession: sessionRow, updatedAttempt: attemptRow, wasDuplicate: false };
  }

  const cleanType = String(eventType || '').trim().toLowerCase();
  const cleanKey = String(eventKey || '').trim() || generateUuid();
  const occIso = occurredAt ? new Date(occurredAt).toISOString() : nowIso();
  const studentRow = await db.get(
    'SELECT full_name, roll_number FROM students WHERE id = ?',
    attemptRow.student_id,
  );
  const studentLabel = studentRow ? `${studentRow.full_name} (${studentRow.roll_number})` : 'Candidate';

  const isTabStrike = TAB_STRIKE_EVENTS.has(cleanType);
  const isFsStrike = cleanType === 'fullscreen_exit';

  let nextTab = sessionRow.tab_violation_count;
  let nextFs = sessionRow.fullscreen_violation_count;
  let nextTotal = sessionRow.total_violation_count;
  let nextNet = sessionRow.network_interruptions_count;
  let nextConcurrent = sessionRow.concurrent_block_count;
  let nextTamper = sessionRow.tamper_attempt_count;
  let nextStage = sessionRow.warning_stage;
  let nextStatus = sessionRow.security_status;
  let shouldTerminate = false;
  let reason = sessionRow.termination_reason;
  let warningNum = 0;

  if (isTabStrike) {
    nextTab += 1;
    nextTotal += 1;
    nextStage = Math.max(nextStage, nextTab);
    warningNum = nextTab;
    if (nextTab > sessionRow.max_tab_violations && policy.auto_submit_on_violation) {
      shouldTerminate = true;
      reason = 'Exceeded Maximum Tab-Switching Violations';
      nextStatus = 'terminated';
    } else if (nextTab >= 2) {
      nextStatus = 'final_warning_2';
    } else {
      nextStatus = nextStatus === 'final_warning_2' ? 'final_warning_2' : 'warned_1';
    }
  } else if (isFsStrike) {
    nextFs += 1;
    nextTotal += 1;
    warningNum = nextFs;
    if (nextFs > sessionRow.max_fullscreen_violations && policy.auto_submit_on_violation) {
      shouldTerminate = true;
      reason = 'Exceeded Maximum Fullscreen Exit Violations';
      nextStatus = 'terminated';
      nextStage = Math.max(nextStage, 3);
    } else if (nextFs === sessionRow.max_fullscreen_violations) {
      nextStatus = 'final_warning_2';
      nextStage = Math.max(nextStage, 2);
    } else {
      nextStatus = nextStatus === 'final_warning_2' ? 'final_warning_2' : 'warned_1';
      nextStage = Math.max(nextStage, 1);
    }
  } else if (cleanType === 'network_disconnected') {
    nextNet += 1;
  } else if (['concurrent_session_rejected', 'session_hijack_blocked', 'duplicate_tab_blocked'].includes(cleanType)) {
    nextConcurrent += 1;
    nextTotal += 1;
  } else if (['tamper_detected', 'rate_limit_exceeded'].includes(cleanType)) {
    nextTamper += 1;
    nextTotal += 1;
  } else if (
    ['restricted_shortcut', 'clipboard_attempt', 'context_menu_attempt', 'devtools_suspect', 'navigation_attempt', 'automation_suspect'].includes(
      cleanType,
    )
  ) {
    nextTotal += 1;
  }

  const ts = nowIso();
  const inserted = await db.run(
    `INSERT INTO exam_security_events
     (id, security_session_id, attempt_id, student_id, exam_schedule_id, event_key, event_type,
      counts_as_tab_strike, counts_as_fullscreen_strike, warning_number, details, occurred_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (attempt_id, event_key) DO NOTHING`,
    generateUuid(),
    sessionRow.id,
    attemptRow.id,
    attemptRow.student_id,
    attemptRow.exam_schedule_id,
    cleanKey,
    cleanType,
    isTabStrike ? 1 : 0,
    isFsStrike ? 1 : 0,
    warningNum,
    JSON.stringify(details || {}),
    occIso,
    ts,
  );

  if (!inserted.changes) {
    return { updatedSession: sessionRow, updatedAttempt: attemptRow, wasDuplicate: true };
  }

  if (isTabStrike && nextTab >= 2 && !shouldTerminate) {
    await emitSecurityAlertInternal(db, {
      scheduleId: attemptRow.exam_schedule_id,
      attemptId: attemptRow.id,
      studentId: attemptRow.student_id,
      alertType: 'repeated_tab_switching',
      severity: 'high',
      title: `Repeated Tab Switching (${nextTab}/${sessionRow.max_tab_violations})`,
      message: `${studentLabel} reached final tab-switching warning (${nextTab}/${sessionRow.max_tab_violations}).`,
      dedupeKey: `tab_warn_${attemptRow.id}_${nextTab}`,
      metadata: { tab_violation_count: nextTab },
    });
  } else if (['concurrent_session_rejected', 'session_hijack_blocked'].includes(cleanType)) {
    await emitSecurityAlertInternal(db, {
      scheduleId: attemptRow.exam_schedule_id,
      attemptId: attemptRow.id,
      studentId: attemptRow.student_id,
      alertType: 'unauthorized_session_access',
      severity: 'high',
      title: 'Unauthorized Concurrent Session Blocked',
      message: `${studentLabel} had a secondary device/session access attempt rejected.`,
      dedupeKey: `sess_block_${cleanKey}`,
      metadata: details || {},
    });
  } else if (['tamper_detected', 'rate_limit_exceeded', 'devtools_suspect'].includes(cleanType)) {
    await emitSecurityAlertInternal(db, {
      scheduleId: attemptRow.exam_schedule_id,
      attemptId: attemptRow.id,
      studentId: attemptRow.student_id,
      alertType: cleanType === 'rate_limit_exceeded' ? 'suspicious_api_activity' : 'potential_tampering',
      severity: 'high',
      title: cleanType === 'rate_limit_exceeded' ? 'Suspicious API Request Burst' : 'Potential Client Tampering Flagged',
      message: `${studentLabel} triggered ${cleanType}.`,
      dedupeKey: `tamper_${attemptRow.id}_${cleanType}_${Math.floor(Date.now() / 60000)}`,
      metadata: details || {},
    });
  }

  if (shouldTerminate) {
    const finalSubmitTime =
      Date.now() > Date.parse(attemptRow.deadline_at) ? attemptRow.deadline_at : ts;

    const updatedSession = await db.get(
      `UPDATE exam_security_sessions
       SET tab_violation_count = ?, fullscreen_violation_count = ?, total_violation_count = ?,
           network_interruptions_count = ?, tamper_attempt_count = ?, concurrent_block_count = ?,
           warning_stage = ?, security_status = 'terminated', is_terminated = 1,
           termination_reason = ?, terminated_at = ?, ai_risk_level = 'CRITICAL', ai_risk_score = 100,
           last_heartbeat_at = ?, updated_at = ?
       WHERE id = ?
       RETURNING *`,
      nextTab,
      nextFs,
      nextTotal,
      nextNet,
      nextTamper,
      nextConcurrent,
      Math.max(nextStage, 3),
      reason,
      ts,
      ts,
      ts,
      sessionRow.id,
    );

    const updatedAttempt = await db.get(
      "UPDATE quiz_attempts SET status = 'auto_submitted', submitted_at = ?, updated_at = ? WHERE id = ? RETURNING *",
      finalSubmitTime,
      ts,
      attemptRow.id,
    );

    const studentUserRow = await db.get(
      'SELECT user_id FROM students WHERE id = ? LIMIT 1',
      attemptRow.student_id,
    );
    await evaluateAttemptInternal(db, attemptRow.id, studentUserRow?.user_id || null);

    await emitSecurityAlertInternal(db, {
      scheduleId: attemptRow.exam_schedule_id,
      attemptId: attemptRow.id,
      studentId: attemptRow.student_id,
      alertType: 'exam_terminated',
      severity: 'critical',
      title: 'Examination Automatically Terminated',
      message: `${studentLabel} was auto-submitted: ${reason}.`,
      dedupeKey: `term_${attemptRow.id}`,
      metadata: { termination_reason: reason },
    });

    return { updatedSession, updatedAttempt, wasDuplicate: false };
  }

  const aiScore = Math.min(100, nextTab * 30 + nextFs * 25 + nextTamper * 25 + nextConcurrent * 20);
  const aiLevel = aiScore >= 75 ? 'HIGH' : aiScore >= 30 ? 'MEDIUM' : 'LOW';

  const updatedSession = await db.get(
    `UPDATE exam_security_sessions
     SET tab_violation_count = ?, fullscreen_violation_count = ?, total_violation_count = ?,
         network_interruptions_count = ?, tamper_attempt_count = ?, concurrent_block_count = ?,
         warning_stage = ?, security_status = ?, ai_risk_level = ?, ai_risk_score = ?,
         last_heartbeat_at = ?, updated_at = ?
     WHERE id = ?
     RETURNING *`,
    nextTab,
    nextFs,
    nextTotal,
    nextNet,
    nextTamper,
    nextConcurrent,
    nextStage,
    nextStatus,
    aiLevel,
    aiScore,
    ts,
    ts,
    sessionRow.id,
  );

  return { updatedSession, updatedAttempt: attemptRow, wasDuplicate: false };
}

async function initSecuritySessionInternal(db, studentId, attemptId, clientToken = null) {
  const attempt = await db.get(
    'SELECT * FROM quiz_attempts WHERE id = ? AND student_id = ? LIMIT 1',
    attemptId,
    studentId,
  );
  if (!attempt) {
    throw createHttpError('Examination attempt not found.', 404);
  }
  const policy = await getEffectivePolicy(db, attempt.exam_schedule_id);
  const ts = nowIso();
  const expiresAt = new Date(Date.now() + policy.session_idle_timeout_minutes * 60000).toISOString();

  let session = await db.get(
    'SELECT * FROM exam_security_sessions WHERE attempt_id = ? LIMIT 1',
    attemptId,
  );

  if (!session) {
    session = await db.get(
      `INSERT INTO exam_security_sessions
       (id, attempt_id, assignment_id, student_id, exam_schedule_id,
        max_tab_violations, max_fullscreen_violations, active_client_token,
        session_signature, session_expires_at, last_heartbeat_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (attempt_id) DO UPDATE SET
         last_heartbeat_at = excluded.last_heartbeat_at,
         session_expires_at = excluded.session_expires_at,
         updated_at = excluded.updated_at
       RETURNING *`,
      generateUuid(),
      attempt.id,
      attempt.assignment_id,
      attempt.student_id,
      attempt.exam_schedule_id,
      policy.max_tab_violations,
      policy.max_fullscreen_violations,
      clientToken || null,
      generateUuid().replace(/-/g, ''),
      expiresAt,
      ts,
      ts,
      ts,
    );

    await db.run(
      `INSERT INTO exam_security_events
       (id, security_session_id, attempt_id, student_id, exam_schedule_id, event_key, event_type,
        counts_as_tab_strike, counts_as_fullscreen_strike, warning_number, details, occurred_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'session_started', 0, 0, 0, ?, ?, ?)
       ON CONFLICT (attempt_id, event_key) DO NOTHING`,
      generateUuid(),
      session.id,
      attempt.id,
      attempt.student_id,
      attempt.exam_schedule_id,
      `start_${attempt.id}`,
      JSON.stringify({ attempt_number: attempt.attempt_number }),
      ts,
      ts,
    );
  } else if (clientToken && session.active_client_token !== clientToken) {
    session = await db.get(
      'UPDATE exam_security_sessions SET active_client_token = ?, last_heartbeat_at = ?, session_expires_at = ?, updated_at = ? WHERE id = ? RETURNING *',
      clientToken,
      ts,
      expiresAt,
      ts,
      session.id,
    );
  } else {
    session = await db.get(
      'UPDATE exam_security_sessions SET last_heartbeat_at = ?, session_expires_at = ?, updated_at = ? WHERE id = ? RETURNING *',
      ts,
      expiresAt,
      ts,
      session.id,
    );
  }

  return { session, attempt, policy };
}

export const SECURITY_AND_AI_RPC_HANDLERS = {
  student_init_exam_security_session: async (db, caller, params = {}) => {
    const studentId = requireApprovedStudent(caller);
    const attemptId = String(params.p_attempt_id || '').trim();
    const clientToken = String(params.p_client_token || '').trim() || null;
    return runInTransaction(db, async (tx) => {
      const { session, attempt, policy } = await initSecuritySessionInternal(
        tx,
        studentId,
        attemptId,
        clientToken,
      );
      return serializeSecurityState(session, attempt, policy, false);
    });
  },

  student_record_exam_security_event: async (db, caller, params = {}) => {
    const studentId = requireApprovedStudent(caller);
    const attemptId = String(params.p_attempt_id || '').trim();
    const eventType = String(params.p_event_type || '').trim();
    const eventKey = String(params.p_event_key || '').trim();
    const details = params.p_details || {};
    const clientToken = String(params.p_client_token || '').trim() || null;
    const pendingAnswers = Array.isArray(params.p_pending_answers) ? params.p_pending_answers : [];

    return runInTransaction(db, async (tx) => {
      const { session, attempt, policy } = await initSecuritySessionInternal(
        tx,
        studentId,
        attemptId,
        clientToken,
      );
      await flushPendingAnswers(tx, attempt, pendingAnswers);
      const { updatedSession, updatedAttempt, wasDuplicate } = await processSecurityEventInternal(
        tx,
        session,
        attempt,
        policy,
        { eventType, eventKey, details },
      );
      return serializeSecurityState(updatedSession, updatedAttempt, policy, wasDuplicate);
    });
  },

  student_sync_exam_security_events: async (db, caller, params = {}) => {
    const studentId = requireApprovedStudent(caller);
    const attemptId = String(params.p_attempt_id || '').trim();
    const events = Array.isArray(params.p_events) ? params.p_events : [];
    const pendingAnswers = Array.isArray(params.p_pending_answers) ? params.p_pending_answers : [];
    const clientToken = String(params.p_client_token || '').trim() || null;

    return runInTransaction(db, async (tx) => {
      let { session, attempt, policy } = await initSecuritySessionInternal(
        tx,
        studentId,
        attemptId,
        clientToken,
      );
      await flushPendingAnswers(tx, attempt, pendingAnswers);
      for (const ev of events) {
        const res = await processSecurityEventInternal(tx, session, attempt, policy, {
          eventType: ev?.event_type,
          eventKey: ev?.event_key,
          details: ev?.details || {},
          occurredAt: ev?.occurred_at || null,
        });
        session = res.updatedSession;
        attempt = res.updatedAttempt;
      }
      return serializeSecurityState(session, attempt, policy, false);
    });
  },

  student_get_assignment_security_lock: async (db, caller, params = {}) => {
    if (!caller?.studentId || !caller?.isApprovedStudent) {
      return { is_terminated: false };
    }
    const assignmentId = String(params.p_assignment_id || '').trim();
    const row = await db.get(
      `SELECT ess.* FROM exam_security_sessions ess
       JOIN quiz_attempts qa ON qa.id = ess.attempt_id
       WHERE ess.assignment_id = ? AND ess.student_id = ?
       ORDER BY qa.attempt_number DESC LIMIT 1`,
      assignmentId,
      caller.studentId,
    );

    if (!row) return { is_terminated: false };
    return {
      is_terminated: Boolean(row.is_terminated),
      termination_reason: row.termination_reason,
      terminated_at: row.terminated_at,
      tab_violation_count: row.tab_violation_count,
      max_tab_violations: row.max_tab_violations,
      fullscreen_violation_count: row.fullscreen_violation_count,
      max_fullscreen_violations: row.max_fullscreen_violations,
    };
  },

  student_verify_exam_session: async (db, caller, params = {}) => {
    const studentId = requireApprovedStudent(caller);
    const attemptId = String(params.p_attempt_id || '').trim();
    const clientToken = String(params.p_client_token || '').trim() || null;
    const fp = String(params.p_device_fingerprint || '').trim() || null;
    const caps = params.p_browser_capabilities || {};

    return runInTransaction(db, async (tx) => {
      const ok = await checkAndBumpRateLimit(tx, `verify_${attemptId}`, 10, 40);
      if (!ok) {
        throw createHttpError('Too many rapid session verification requests detected.', 429);
      }

      const { session, attempt, policy } = await initSecuritySessionInternal(
        tx,
        studentId,
        attemptId,
        clientToken,
      );

      if (
        attempt.status === 'in_progress' &&
        !session.is_terminated &&
        session.device_fingerprint &&
        fp &&
        session.device_fingerprint !== fp &&
        session.last_heartbeat_at &&
        Date.now() - Date.parse(session.last_heartbeat_at) < 25000
      ) {
        const res = await processSecurityEventInternal(tx, session, attempt, policy, {
          eventType: 'session_hijack_blocked',
          eventKey: `hijack_${fp}_${Math.floor(Date.now() / 5000)}`,
          details: { attempted_fingerprint: fp, active_fingerprint: session.device_fingerprint },
        });
        return {
          authorized: false,
          reason: 'This examination session is currently active on another device/browser.',
          state: serializeSecurityState(res.updatedSession, res.updatedAttempt, policy, false),
        };
      }

      const ts = nowIso();
      const updated = await tx.get(
        `UPDATE exam_security_sessions
         SET device_fingerprint = ?,
             browser_capabilities = ?,
             last_heartbeat_at = ?,
             updated_at = ?
         WHERE id = ?
         RETURNING *`,
        session.device_fingerprint || fp,
        JSON.stringify(caps || {}),
        ts,
        ts,
        session.id,
      );

      return {
        authorized: true,
        state: serializeSecurityState(updated, attempt, policy, false),
      };
    });
  },

  student_verify_question_access: async (db, caller, params = {}) => {
    const studentId = requireApprovedStudent(caller);
    const attemptId = String(params.p_attempt_id || '').trim();
    const questionId = String(params.p_question_id || '').trim();
    const attempt = await db.get(
      'SELECT * FROM quiz_attempts WHERE id = ? AND student_id = ? LIMIT 1',
      attemptId,
      studentId,
    );
    if (!attempt) {
      throw createHttpError('Examination attempt not found.', 404);
    }
    const orderList = parseJsonSafe(attempt.question_order, []);
    if (!orderList.some((q) => q.question_id === questionId)) {
      throw createHttpError('Unauthorized question access outside assigned exam attempt.', 403);
    }
    return { valid: true };
  },

  report_auth_security_incident: async (db, _caller, params = {}) => {
    const identifier = String(params.p_identifier_hint || 'unknown').trim().slice(0, 120);
    const portal =
      String(params.p_portal_type || 'student').trim().toLowerCase() === 'admin'
        ? 'admin'
        : 'student';
    const incidentType = String(params.p_incident_type || 'failed_login').trim().slice(0, 60);
    const details = params.p_details || {};
    const ts = nowIso();

    await db.run(
      `INSERT INTO exam_auth_security_events
       (id, identifier_hint, portal_type, incident_type, attempt_count, details, occurred_at)
       VALUES (?, ?, ?, ?, 1, ?, ?)`,
      generateUuid(),
      identifier,
      portal,
      incidentType,
      JSON.stringify(details),
      ts,
    );

    const recentRow = await db.get(
      'SELECT COUNT(*) AS c FROM exam_auth_security_events WHERE identifier_hint = ? AND occurred_at >= ?',
      identifier,
      new Date(Date.now() - 10 * 60000).toISOString(),
    );
    const recentFailures = Number(recentRow?.c || 0);

    if (recentFailures >= 5) {
      await emitSecurityAlertInternal(db, {
        alertType: 'auth_failure',
        severity: portal === 'admin' ? 'critical' : 'high',
        title: `Repeated ${portal} Authentication Failures`,
        message: `${recentFailures} failed authentication attempts detected for "${identifier}" in 10 minutes.`,
        dedupeKey: `auth_fail_${portal}_${identifier}_${Math.floor(Date.now() / 600000)}`,
        metadata: { identifier, portal, recentFailures },
      });
    }

    return { recorded: true, recent_failures: recentFailures };
  },

  // --------------------------------------------------------------------------
  // Exam Security (Staff / Admin Intelligence & Policies)
  // --------------------------------------------------------------------------
  admin_get_exam_security_policy: async (db, caller, params = {}) => {
    requireStaff(caller);
    return getEffectivePolicy(db, String(params.p_exam_schedule_id || '').trim());
  },

  admin_upsert_exam_security_policy: async (db, caller, params = {}) => {
    requireAdmin(caller);
    return SECURITY_AND_AI_RPC_HANDLERS.admin_upsert_exam_security_policy_v2(db, caller, params);
  },

  admin_upsert_exam_security_policy_v2: async (db, caller, params = {}) => {
    requireAdmin(caller);
    const scheduleId = String(params.p_exam_schedule_id || '').trim();
    if (!(await db.get('SELECT 1 FROM exam_schedules WHERE id = ?', scheduleId))) {
      throw createHttpError('Examination schedule not found.', 404);
    }

    const ts = nowIso();
    const row = hydrateRow(
      await db.get(
        `INSERT INTO exam_security_policies
         (id, exam_schedule_id, max_tab_violations, max_fullscreen_violations, require_fullscreen,
          enable_devtools_guard, allow_navigation_restrictions, allow_clipboard_restrictions,
          session_idle_timeout_minutes, network_grace_period_seconds, auto_submit_on_violation,
          suspicious_activity_threshold, retention_days, updated_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (exam_schedule_id) DO UPDATE SET
           max_tab_violations = excluded.max_tab_violations,
           max_fullscreen_violations = excluded.max_fullscreen_violations,
           require_fullscreen = excluded.require_fullscreen,
           enable_devtools_guard = excluded.enable_devtools_guard,
           allow_navigation_restrictions = excluded.allow_navigation_restrictions,
           allow_clipboard_restrictions = excluded.allow_clipboard_restrictions,
           session_idle_timeout_minutes = excluded.session_idle_timeout_minutes,
           network_grace_period_seconds = excluded.network_grace_period_seconds,
           auto_submit_on_violation = excluded.auto_submit_on_violation,
           suspicious_activity_threshold = excluded.suspicious_activity_threshold,
           retention_days = excluded.retention_days,
           updated_by = excluded.updated_by,
           updated_at = excluded.updated_at
         RETURNING *`,
        generateUuid(),
        scheduleId,
        Number(params.p_max_tab_violations ?? 2),
        Number(params.p_max_fullscreen_violations ?? 2),
        params.p_require_fullscreen === false ? 0 : 1,
        params.p_enable_devtools_guard === false ? 0 : 1,
        params.p_allow_navigation_restrictions === false ? 0 : 1,
        params.p_allow_clipboard_restrictions === false ? 0 : 1,
        Number(params.p_session_idle_timeout_minutes ?? 15),
        Number(params.p_network_grace_period_seconds ?? 120),
        params.p_auto_submit_on_violation === false ? 0 : 1,
        Number(params.p_suspicious_activity_threshold ?? 4),
        Number(params.p_retention_days ?? 180),
        caller.user.id,
        ts,
        ts,
      ),
    );
    return row;
  },

  admin_get_security_overview: async (db, caller, params = {}) => {
    requireStaff(caller);
    const scheduleId = String(params.p_exam_schedule_id || '').trim() || null;
    const ts = nowIso();

    const activeRow = scheduleId
      ? await db.get(
          'SELECT COUNT(*) AS c FROM exam_schedules WHERE is_available = 1 AND ? BETWEEN starts_at AND ends_at AND id = ?',
          ts,
          scheduleId,
        )
      : await db.get(
          'SELECT COUNT(*) AS c FROM exam_schedules WHERE is_available = 1 AND ? BETWEEN starts_at AND ends_at',
          ts,
        );
    const activeExams = Number(activeRow?.c || 0);

    const sessions = scheduleId
      ? await db.all(
          `SELECT ess.*, qa.status AS attempt_status
           FROM exam_security_sessions ess
           JOIN quiz_attempts qa ON qa.id = ess.attempt_id
           WHERE ess.exam_schedule_id = ?`,
          scheduleId,
        )
      : await db.all(
          `SELECT ess.*, qa.status AS attempt_status
           FROM exam_security_sessions ess
           JOIN quiz_attempts qa ON qa.id = ess.attempt_id`,
        );

    return {
      active_exams_count: activeExams,
      active_attempts_count: sessions.filter((s) => s.attempt_status === 'in_progress').length,
      monitored_sessions_count: sessions.length,
      warned_sessions_count: sessions.filter((s) =>
        ['warned_1', 'final_warning_2'].includes(s.security_status),
      ).length,
      terminated_count: sessions.filter((s) => Boolean(s.is_terminated)).length,
      total_violations_count: sessions.reduce((a, s) => a + Number(s.total_violation_count || 0), 0),
      total_tab_switches: sessions.reduce((a, s) => a + Number(s.tab_violation_count || 0), 0),
      total_fullscreen_exits: sessions.reduce(
        (a, s) => a + Number(s.fullscreen_violation_count || 0),
        0,
      ),
    };
  },

  admin_get_security_intelligence_summary: async (db, caller, params = {}) => {
    requireStaff(caller);
    const scheduleId = String(params.p_exam_schedule_id || '').trim() || null;
    const base = await SECURITY_AND_AI_RPC_HANDLERS.admin_get_security_overview(db, caller, params);
    const sessions = scheduleId
      ? await db.all('SELECT * FROM exam_security_sessions WHERE exam_schedule_id = ?', scheduleId)
      : await db.all('SELECT * FROM exam_security_sessions');

    const unreadRow = scheduleId
      ? await db.get(
          "SELECT COUNT(*) AS c FROM exam_security_alerts WHERE status = 'unread' AND (exam_schedule_id = ? OR exam_schedule_id IS NULL)",
          scheduleId,
        )
      : await db.get("SELECT COUNT(*) AS c FROM exam_security_alerts WHERE status = 'unread'");
    const unreadAlerts = Number(unreadRow?.c || 0);

    return {
      ...base,
      repeated_violators_count: sessions.filter(
        (s) => s.tab_violation_count >= 2 || s.fullscreen_violation_count >= 2,
      ).length,
      network_interruptions_total: sessions.reduce(
        (a, s) => a + Number(s.network_interruptions_count || 0),
        0,
      ),
      session_duplications_total: sessions.reduce(
        (a, s) => a + Number(s.concurrent_block_count || 0),
        0,
      ),
      tamper_attempts_total: sessions.reduce((a, s) => a + Number(s.tamper_attempt_count || 0), 0),
      unread_alerts_count: unreadAlerts,
      high_risk_sessions_count: sessions.filter((s) => s.ai_risk_level === 'HIGH').length,
      critical_risk_sessions_count: sessions.filter((s) => s.ai_risk_level === 'CRITICAL').length,
    };
  },

  admin_get_security_monitor_rows: (db, caller, params = {}) =>
    SECURITY_AND_AI_RPC_HANDLERS.admin_get_security_monitor_rows_v2(db, caller, params),

  admin_get_security_monitor_rows_v2: async (db, caller, params = {}) => {
    requireStaff(caller);
    const scheduleId = String(params.p_exam_schedule_id || '').trim() || null;
    const filter = String(params.p_status_filter || 'all').trim().toLowerCase();
    const search = String(params.p_search || '').trim().toLowerCase();

    const baseSelect = `SELECT
           ess.id AS security_session_id, ess.attempt_id, ess.assignment_id, s.id AS student_id,
           s.roll_number, s.full_name, es.id AS exam_schedule_id, es.title AS exam_title,
           qs.title AS quiz_set_title, qa.status AS attempt_status, ess.security_status,
           ess.tab_violation_count, ess.max_tab_violations,
           ess.fullscreen_violation_count, ess.max_fullscreen_violations,
           ess.total_violation_count, ess.network_interruptions_count,
           ess.concurrent_block_count, ess.tamper_attempt_count,
           ess.ai_risk_level, ess.ai_risk_score, ess.ai_risk_summary,
           ess.warning_stage, ess.is_terminated, ess.termination_reason,
           ess.terminated_at, ess.last_heartbeat_at, qa.started_at, qa.submitted_at
         FROM exam_security_sessions ess
         JOIN quiz_attempts qa ON qa.id = ess.attempt_id
         JOIN students s ON s.id = ess.student_id
         JOIN exam_schedules es ON es.id = ess.exam_schedule_id
         JOIN quiz_sets qs ON qs.id = qa.quiz_set_id`;

    const rawRows = scheduleId
      ? await db.all(
          `${baseSelect} WHERE ess.exam_schedule_id = ?
           ORDER BY ess.is_terminated DESC, ess.total_violation_count DESC, ess.updated_at DESC`,
          scheduleId,
        )
      : await db.all(
          `${baseSelect}
           ORDER BY ess.is_terminated DESC, ess.total_violation_count DESC, ess.updated_at DESC`,
        );

    const rows = hydrateRows(rawRows);
    return rows.filter((r) => {
      if (filter === 'active' && r.attempt_status !== 'in_progress') return false;
      if (filter === 'warned' && !['warned_1', 'final_warning_2'].includes(r.security_status))
        return false;
      if (filter === 'terminated' && !r.is_terminated) return false;
      if (filter === 'high_risk' && !['HIGH', 'CRITICAL'].includes(r.ai_risk_level)) return false;
      if (filter === 'clean' && (r.total_violation_count > 0 || r.is_terminated)) return false;
      if (
        search &&
        !r.roll_number.toLowerCase().includes(search) &&
        !r.full_name.toLowerCase().includes(search) &&
        !r.exam_title.toLowerCase().includes(search)
      ) {
        return false;
      }
      return true;
    });
  },

  admin_get_attempt_security_events: async (db, caller, params = {}) => {
    requireStaff(caller);
    const attemptId = String(params.p_attempt_id || '').trim();
    return hydrateRows(
      await db.all(
        `SELECT id, event_type, counts_as_tab_strike, counts_as_fullscreen_strike,
                warning_number, details, occurred_at
         FROM exam_security_events
         WHERE attempt_id = ?
         ORDER BY occurred_at DESC, created_at DESC`,
        attemptId,
      ),
    );
  },

  admin_get_security_alerts: async (db, caller, params = {}) => {
    requireStaff(caller);
    const status = String(params.p_status || 'all').trim().toLowerCase();
    const limit = Math.max(1, Math.min(200, Number(params.p_limit || 40)));

    const selectPart = `SELECT a.id, a.exam_schedule_id, a.attempt_id, a.student_id,
                s.roll_number, s.full_name AS student_name,
                a.alert_type, a.severity, a.title, a.message, a.status,
                a.metadata, a.created_at, a.acknowledged_at
         FROM exam_security_alerts a
         LEFT JOIN students s ON s.id = a.student_id`;
    const orderPart = `ORDER BY CASE a.status WHEN 'unread' THEN 0 WHEN 'acknowledged' THEN 1 ELSE 2 END,
                  CASE a.severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'warning' THEN 2 ELSE 3 END,
                  a.created_at DESC
         LIMIT ?`;

    return hydrateRows(
      status === 'all'
        ? await db.all(`${selectPart} ${orderPart}`, limit)
        : await db.all(`${selectPart} WHERE a.status = ? ${orderPart}`, status, limit),
    );
  },

  admin_acknowledge_security_alert: async (db, caller, params = {}) => {
    requireStaff(caller);
    const alertId = String(params.p_alert_id || '').trim();
    const status = String(params.p_status || 'acknowledged').trim().toLowerCase();
    if (!['unread', 'acknowledged', 'resolved'].includes(status)) {
      throw createHttpError('Invalid alert status.', 400);
    }

    const ts = nowIso();
    const ackBy = ['acknowledged', 'resolved'].includes(status) ? caller.user.id : null;
    const ackAt = ['acknowledged', 'resolved'].includes(status) ? ts : null;

    const updated = await db.get(
      `UPDATE exam_security_alerts
       SET status = ?, acknowledged_by = ?, acknowledged_at = ?, updated_at = ?
       WHERE id = ?
       RETURNING *`,
      status,
      ackBy,
      ackAt,
      ts,
      alertId,
    );
    if (!updated) {
      throw createHttpError('Security alert not found.', 404);
    }
    return hydrateRow(updated);
  },

  admin_save_attempt_ai_risk: async (db, caller, params = {}) => {
    requireStaff(caller);
    const attemptId = String(params.p_attempt_id || '').trim();
    const riskLevel = String(params.p_risk_level || 'LOW').trim().toUpperCase();
    const riskScore = Math.max(0, Math.min(100, Number(params.p_risk_score ?? 0)));
    const summary = String(params.p_summary || '').trim() || null;

    const ts = nowIso();
    const updated = await db.get(
      `UPDATE exam_security_sessions
       SET ai_risk_level = ?, ai_risk_score = ?, ai_risk_summary = ?, ai_analyzed_at = ?, updated_at = ?
       WHERE attempt_id = ?
       RETURNING *`,
      riskLevel,
      riskScore,
      summary,
      ts,
      ts,
      attemptId,
    );
    if (!updated) {
      throw createHttpError('Security session record not found.', 404);
    }
    return hydrateRow(updated);
  },

  admin_apply_security_retention: async (db, caller, params = {}) => {
    requireAdmin(caller);
    const scheduleId = String(params.p_exam_schedule_id || '').trim() || null;
    const days = scheduleId ? (await getEffectivePolicy(db, scheduleId)).retention_days : 180;
    const cutoff = new Date(Date.now() - Math.max(30, days) * 86400 * 1000).toISOString();

    const del = scheduleId
      ? await db.run(
          'DELETE FROM exam_security_events WHERE exam_schedule_id = ? AND occurred_at < ?',
          scheduleId,
          cutoff,
        )
      : await db.run('DELETE FROM exam_security_events WHERE occurred_at < ?', cutoff);

    const count = del.changes || 0;
    await writeAuditLog(db, {
      actorUserId: caller.user.id,
      actorRole: caller.role,
      action: 'apply_security_retention',
      targetTable: 'exam_security_events',
      targetId: scheduleId,
      newValues: { deleted_events: count, retention_days: days },
      reason: 'Scheduled security log retention cleanup',
    });
    return count;
  },

  // --------------------------------------------------------------------------
  // AI Question Generator & Subject PDF Library RPCs
  // --------------------------------------------------------------------------
  admin_list_subject_materials: async (db, caller) => {
    requireStaff(caller);
    return hydrateRows(
      await db.all(
        `SELECT id, subject_label, file_name, mime_type, extraction_method,
                char_count, chunk_count, concept_summary, extracted_topics, created_at
         FROM ai_subject_materials
         ORDER BY created_at DESC`,
      ),
    );
  },

  admin_delete_subject_material: async (db, caller, params = {}) => {
    requireStaff(caller);
    const id = String(params.p_material_id || '').trim();
    const deleted = await db.get(
      'DELETE FROM ai_subject_materials WHERE id = ? RETURNING id, file_name',
      id,
    );
    if (!deleted) {
      throw createHttpError('Subject PDF material not found.', 404);
    }
    return { deleted_id: deleted.id, file_name: deleted.file_name };
  },

  admin_list_ai_generation_jobs: async (db, caller) => {
    requireStaff(caller);
    return hydrateRows(
      await db.all(
        `SELECT j.id, j.exam_topic, j.subjects, j.chapters_subtopics, j.difficulty,
                j.company_category, j.research_provider, j.research_mode, j.research_warning,
                j.status, j.progress_percent, j.error_message,
                (SELECT COUNT(*) FROM ai_generated_questions q WHERE q.job_id = j.id AND q.set_code = 'SET_A') AS set_a_count,
                (SELECT COUNT(*) FROM ai_generated_questions q WHERE q.job_id = j.id AND q.set_code = 'SET_B') AS set_b_count,
                (SELECT COUNT(*) FROM ai_generated_questions q WHERE q.job_id = j.id AND q.set_code = 'SET_C') AS set_c_count,
                (SELECT COUNT(*) FROM ai_generated_questions q WHERE q.job_id = j.id) AS total_count,
                j.published_at, j.created_at
         FROM ai_generation_jobs j
         ORDER BY j.created_at DESC`,
      ),
    );
  },

  admin_get_ai_generation_job_detail: async (db, caller, params = {}) => {
    requireStaff(caller);
    const jobId = String(params.p_job_id || '').trim();
    const job = hydrateRow(
      await db.get('SELECT * FROM ai_generation_jobs WHERE id = ? LIMIT 1', jobId),
    );
    if (!job) {
      throw createHttpError('AI generation job not found.', 404);
    }
    const questions = hydrateRows(
      await db.all(
        `SELECT * FROM ai_generated_questions
         WHERE job_id = ?
         ORDER BY set_code ASC, question_number ASC`,
        jobId,
      ),
    );
    return { job, questions };
  },

  admin_update_ai_generated_question: async (db, caller, params = {}) => {
    requireStaff(caller);
    const qId = String(params.p_question_id || '').trim();
    const qText = String(params.p_question_text || '').trim();
    const optA = String(params.p_option_a || '').trim();
    const optB = String(params.p_option_b || '').trim();
    const optC = String(params.p_option_c || '').trim();
    const optD = String(params.p_option_d || '').trim();
    const correct = String(params.p_correct_option || '').trim().toUpperCase();
    const explanation = String(params.p_explanation || '').trim();

    if (!qText || !optA || !optB || !optC || !optD || !explanation) {
      throw createHttpError('Question text, all four options, and explanation are required.', 400);
    }
    if (!['A', 'B', 'C', 'D'].includes(correct)) {
      throw createHttpError('Correct option must be A, B, C, or D.', 400);
    }

    const existingQ = await db.get(
      'SELECT * FROM ai_generated_questions WHERE id = ? LIMIT 1',
      qId,
    );
    if (!existingQ) {
      throw createHttpError('Generated question not found.', 404);
    }

    const diff = ['easy', 'medium', 'hard'].includes(String(params.p_difficulty || '').toLowerCase())
      ? String(params.p_difficulty).toLowerCase()
      : 'medium';
    const ts = nowIso();

    const updated = await db.get(
      `UPDATE ai_generated_questions
       SET question_text = ?, option_a = ?, option_b = ?, option_c = ?, option_d = ?,
           correct_option = ?, explanation = ?,
           subject_name = ?, topic = ?, subtopic = ?, difficulty = ?, question_category = ?,
           source_url = ?, source_references = ?, learning_references = ?,
           validation_status = 'verified', is_admin_edited = 1,
           edited_by = ?, edited_at = ?, updated_at = ?
       WHERE id = ?
       RETURNING *`,
      qText,
      optA,
      optB,
      optC,
      optD,
      correct,
      explanation,
      String(params.p_subject_name || '').trim() || existingQ.subject_name,
      params.p_topic !== undefined && params.p_topic !== null
        ? String(params.p_topic).trim()
        : existingQ.topic,
      params.p_subtopic !== undefined && params.p_subtopic !== null
        ? String(params.p_subtopic).trim()
        : existingQ.subtopic,
      diff,
      String(params.p_question_category || '').trim() || existingQ.question_category,
      String(params.p_source_url || '').trim() || null,
      params.p_source_references
        ? JSON.stringify(params.p_source_references)
        : existingQ.source_references,
      params.p_learning_references
        ? JSON.stringify(params.p_learning_references)
        : existingQ.learning_references,
      caller.user.id,
      ts,
      ts,
      qId,
    );

    return hydrateRow(updated);
  },

  admin_delete_ai_generated_question: async (db, caller, params = {}) => {
    requireStaff(caller);
    const qId = String(params.p_question_id || '').trim();
    const deleted = await db.get(
      'DELETE FROM ai_generated_questions WHERE id = ? RETURNING id, job_id, set_code',
      qId,
    );
    if (!deleted) {
      throw createHttpError('Generated question not found.', 404);
    }
    return deleted;
  },

  admin_publish_ai_sets_to_bank: async (db, caller, params = {}) => {
    requireStaff(caller);
    const jobId = String(params.p_job_id || '').trim();

    return runInTransaction(db, async (tx) => {
      const job = await tx.get('SELECT * FROM ai_generation_jobs WHERE id = ? LIMIT 1', jobId);
      if (!job) {
        throw createHttpError('AI generation job not found.', 404);
      }

      const cntA = Number(
        (await tx.get(
          "SELECT COUNT(*) AS c FROM ai_generated_questions WHERE job_id = ? AND set_code = 'SET_A'",
          jobId,
        ))?.c || 0,
      );
      const cntB = Number(
        (await tx.get(
          "SELECT COUNT(*) AS c FROM ai_generated_questions WHERE job_id = ? AND set_code = 'SET_B'",
          jobId,
        ))?.c || 0,
      );
      const cntC = Number(
        (await tx.get(
          "SELECT COUNT(*) AS c FROM ai_generated_questions WHERE job_id = ? AND set_code = 'SET_C'",
          jobId,
        ))?.c || 0,
      );

      if (cntA !== 20 || cntB !== 20 || cntC !== 20) {
        throw createHttpError(
          `Cannot publish incomplete sets. Set A, Set B, and Set C must each have exactly 20 questions (60 total). Current counts — Set A: ${cntA}, Set B: ${cntB}, Set C: ${cntC}.`,
          400,
        );
      }

      const ts = nowIso();
      let publishedTotal = 0;
      let archivedLegacy = 0;

      for (const setCode of ['SET_A', 'SET_B', 'SET_C']) {
        const quizSet = await tx.get('SELECT * FROM quiz_sets WHERE code = ? LIMIT 1', setCode);
        if (!quizSet) {
          throw createHttpError(`Target question set ${setCode} does not exist.`, 404);
        }

        const existingQs = await tx.all('SELECT id FROM questions WHERE quiz_set_id = ?', quizSet.id);
        for (const oldQ of existingQs) {
          const isUsed = Boolean(
            (await tx.get('SELECT 1 FROM student_answers WHERE question_id = ? LIMIT 1', oldQ.id)) ||
              (await tx.get(
                'SELECT 1 FROM quiz_attempts WHERE quiz_set_id = ? AND question_order LIKE ? LIMIT 1',
                quizSet.id,
                `%${oldQ.id}%`,
              )),
          );
          if (isUsed) {
            await tx.run(
              'UPDATE questions SET is_active = 0, question_number = NULL, updated_at = ? WHERE id = ?',
              ts,
              oldQ.id,
            );
            archivedLegacy += 1;
          } else {
            await tx.run('DELETE FROM questions WHERE id = ?', oldQ.id);
          }
        }

        await tx.run(
          'UPDATE quiz_sets SET is_active = 1, total_questions = 20, description = ?, updated_at = ? WHERE id = ?',
          `AI Prepared Paper (${quizSet.title}) — Topic: ${String(job.exam_topic).slice(0, 120)}`,
          ts,
          quizSet.id,
        );

        const gens = await tx.all(
          'SELECT * FROM ai_generated_questions WHERE job_id = ? AND set_code = ? ORDER BY question_number ASC',
          jobId,
          setCode,
        );

        let slot = 0;
        for (const gen of gens) {
          slot += 1;
          const newQId = generateUuid();
          await tx.run(
            `INSERT INTO questions
             (id, quiz_set_id, question_number, question_text, option_a, option_b, option_c, option_d,
              correct_option, explanation, is_active, created_by, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
            newQId,
            quizSet.id,
            slot,
            gen.question_text,
            gen.option_a,
            gen.option_b,
            gen.option_c,
            gen.option_d,
            gen.correct_option,
            gen.explanation,
            caller.user.id,
            ts,
            ts,
          );

          await tx.run(
            'UPDATE ai_generated_questions SET published_question_id = ?, updated_at = ? WHERE id = ?',
            newQId,
            ts,
            gen.id,
          );

          await tx.run(
            `INSERT INTO ai_question_metadata
             (question_id, job_id, ai_generated_question_id, subject_name, topic, subtopic, difficulty,
              question_category, source_references, source_url, learning_references, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (question_id) DO UPDATE SET
               job_id = excluded.job_id,
               ai_generated_question_id = excluded.ai_generated_question_id,
               subject_name = excluded.subject_name,
               topic = excluded.topic,
               subtopic = excluded.subtopic,
               difficulty = excluded.difficulty,
               question_category = excluded.question_category,
               source_references = excluded.source_references,
               source_url = excluded.source_url,
               learning_references = excluded.learning_references,
               updated_at = excluded.updated_at`,
            newQId,
            jobId,
            gen.id,
            gen.subject_name,
            gen.topic,
            gen.subtopic,
            gen.difficulty,
            gen.question_category,
            gen.source_references,
            gen.source_url,
            gen.learning_references,
            ts,
            ts,
          );

          publishedTotal += 1;
        }
      }

      await tx.run(
        "UPDATE ai_generation_jobs SET status = 'approved_published', progress_percent = 100, published_by = ?, published_at = ?, updated_at = ? WHERE id = ?",
        caller.user.id,
        ts,
        ts,
        jobId,
      );

      await writeAuditLog(tx, {
        actorUserId: caller.user.id,
        actorRole: caller.role,
        action: 'ai_sets_published',
        targetTable: 'ai_generation_jobs',
        targetId: jobId,
        newValues: {
          exam_topic: job.exam_topic,
          published_questions: publishedTotal,
          archived_legacy_questions: archivedLegacy,
        },
        reason: 'Approved and published AI-generated Set A, Set B, and Set C (20 + 20 + 20 = 60 questions).',
      });

      return {
        job_id: jobId,
        published_questions: publishedTotal,
        archived_legacy_questions: archivedLegacy,
      };
    });
  },

  student_get_published_incorrect_questions: async (db, caller, params = {}) => {
    if (!caller?.studentId) {
      throw createHttpError('Unauthorized.', 401);
    }
    const resultId = String(params.p_exam_result_id || '').trim();
    const res = await db.get(
      "SELECT * FROM exam_results WHERE id = ? AND student_id = ? AND result_status = 'published' LIMIT 1",
      resultId,
      caller.studentId,
    );
    if (!res) {
      throw createHttpError('Result is not published yet or does not belong to your account.', 403);
    }

    const attempt = await db.get('SELECT * FROM quiz_attempts WHERE id = ? LIMIT 1', res.attempt_id);
    const orderList = parseJsonSafe(attempt?.question_order, []).sort(
      (a, b) => Number(a.position) - Number(b.position),
    );

    const out = [];
    for (const item of orderList) {
      const q = await db.get('SELECT * FROM questions WHERE id = ? LIMIT 1', item.question_id);
      if (!q) continue;
      const ansRow = await db.get(
        'SELECT selected_option FROM student_answers WHERE attempt_id = ? AND question_id = ? LIMIT 1',
        attempt.id,
        q.id,
      );
      const sel = ansRow?.selected_option || null;
      if (sel === q.correct_option) continue;

      const meta = hydrateRow(
        await db.get('SELECT * FROM ai_question_metadata WHERE question_id = ? LIMIT 1', q.id),
      );
      const guide = hydrateRow(
        await db.get(
          'SELECT * FROM ai_post_exam_learning_guides WHERE attempt_id = ? AND question_id = ? LIMIT 1',
          attempt.id,
          q.id,
        ),
      );

      out.push({
        exam_result_id: res.id,
        attempt_id: attempt.id,
        question_id: q.id,
        question_position: Number(item.position),
        question_text: q.question_text,
        option_a: q.option_a,
        option_b: q.option_b,
        option_c: q.option_c,
        option_d: q.option_d,
        selected_option: sel,
        correct_option: q.correct_option,
        base_explanation: q.explanation,
        subject_name: guide?.subject_name || meta?.subject_name || null,
        topic: meta?.topic || null,
        subtopic: guide?.subtopic || meta?.subtopic || null,
        source_references: meta?.source_references || [],
        learning_references: meta?.learning_references || [],
        guide_id: guide?.id || null,
        why_incorrect: guide?.why_incorrect || null,
        detailed_explanation: guide?.detailed_explanation || null,
        learning_material: guide?.learning_material || null,
        practice_questions: guide?.practice_questions || [],
        source_links: guide?.source_links || [],
        ai_provider: guide?.ai_provider || null,
      });
    }
    return out;
  },
};
