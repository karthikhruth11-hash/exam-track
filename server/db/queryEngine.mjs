/**
 * Parameterized, RBAC-enforced dual-dialect (PostgreSQL + SQLite) table query engine supporting both:
 * 1) Frontend structured query requests (from localDbClient .from(...))
 * 2) Backend workflow REST query strings (from aiQuizWorkflow, aiAnswerMentorWorkflow, aiSecurityAnalyzerWorkflow)
 */
import {
  generateUuid,
  hydrateRows,
  nowIso,
  serializeValue,
} from './sqliteDb.mjs';

const TABLE_COLUMNS = {
  user_roles: new Set([
    'id', 'user_id', 'role', 'is_active', 'deactivated_at', 'deactivated_by',
    'deactivation_reason', 'assigned_by', 'created_at', 'updated_at',
  ]),
  students: new Set([
    'id', 'user_id', 'roll_number', 'full_name', 'email', 'status',
    'status_reason', 'verified_by', 'verified_at', 'created_at', 'updated_at',
  ]),
  staff_profiles: new Set([
    'id', 'user_id', 'staff_code', 'full_name', 'email', 'department',
    'requested_role', 'assigned_role', 'status', 'status_reason',
    'reviewed_by', 'reviewed_at', 'created_at', 'updated_at',
  ]),
  quiz_sets: new Set([
    'id', 'code', 'title', 'description', 'total_questions', 'is_active',
    'created_by', 'created_at', 'updated_at',
  ]),
  questions: new Set([
    'id', 'quiz_set_id', 'question_number', 'question_text', 'option_a',
    'option_b', 'option_c', 'option_d', 'correct_option', 'explanation',
    'is_active', 'created_by', 'created_at', 'updated_at',
  ]),
  exam_schedules: new Set([
    'id', 'title', 'description', 'default_quiz_set_id', 'exam_date',
    'starts_at', 'ends_at', 'duration_minutes', 'total_questions',
    'total_marks', 'is_available', 'created_by', 'created_at', 'updated_at',
  ]),
  student_assignments: new Set([
    'id', 'exam_schedule_id', 'student_id', 'quiz_set_id', 'assigned_by',
    'assigned_at', 'is_locked', 'reassignment_reason', 'max_attempts',
    'created_at', 'updated_at',
  ]),
  quiz_attempts: new Set([
    'id', 'assignment_id', 'exam_schedule_id', 'student_id', 'quiz_set_id',
    'attempt_number', 'status', 'question_order', 'started_at', 'deadline_at',
    'submitted_at', 'last_saved_at', 'created_at', 'updated_at',
  ]),
  student_answers: new Set([
    'id', 'attempt_id', 'question_id', 'selected_option',
    'is_marked_for_review', 'answered_at', 'created_at', 'updated_at',
  ]),
  exam_results: new Set([
    'id', 'attempt_id', 'assignment_id', 'exam_schedule_id', 'student_id',
    'quiz_set_id', 'total_questions', 'correct_count', 'incorrect_count',
    'unanswered_count', 'marks_obtained', 'total_marks', 'percentage',
    'result_status', 'submitted_at', 'evaluated_at', 'verified_by',
    'verified_at', 'published_by', 'published_at', 'correction_notes',
    'created_at', 'updated_at',
  ]),
  result_publications: new Set([
    'id', 'exam_result_id', 'exam_schedule_id', 'action', 'previous_status',
    'new_status', 'previous_marks', 'new_marks', 'notes', 'acted_by',
    'acted_at', 'created_at',
  ]),
  audit_logs: new Set([
    'id', 'actor_user_id', 'actor_role', 'action', 'target_table',
    'target_id', 'old_values', 'new_values', 'reason', 'created_at',
  ]),
  ai_subject_materials: new Set([
    'id', 'subject_label', 'file_name', 'mime_type', 'extraction_method',
    'char_count', 'chunk_count', 'concept_summary', 'extracted_topics',
    'material_chunks', 'created_by', 'created_at', 'updated_at',
  ]),
  ai_generation_jobs: new Set([
    'id', 'exam_topic', 'subjects', 'chapters_subtopics', 'difficulty',
    'company_category', 'additional_instructions', 'uploaded_materials',
    'extracted_context', 'research_summary', 'discovered_sources',
    'research_provider', 'research_mode', 'research_warning',
    'selected_material_ids', 'strict_topic_focus', 'include_web_research',
    'status', 'progress_percent', 'error_message', 'created_by',
    'published_by', 'published_at', 'created_at', 'updated_at',
  ]),
  ai_generated_questions: new Set([
    'id', 'job_id', 'set_code', 'question_number', 'question_text',
    'option_a', 'option_b', 'option_c', 'option_d', 'correct_option',
    'explanation', 'subject_name', 'topic', 'subtopic', 'difficulty',
    'question_category', 'source_references', 'source_url',
    'learning_references', 'validation_status', 'validation_notes',
    'is_admin_edited', 'edited_by', 'edited_at', 'published_question_id',
    'created_at', 'updated_at',
  ]),
  ai_question_metadata: new Set([
    'question_id', 'job_id', 'ai_generated_question_id', 'subject_name',
    'topic', 'subtopic', 'difficulty', 'question_category',
    'source_references', 'source_url', 'learning_references',
    'created_at', 'updated_at',
  ]),
  ai_post_exam_learning_guides: new Set([
    'id', 'exam_result_id', 'attempt_id', 'student_id', 'question_id',
    'selected_option', 'correct_option', 'why_incorrect',
    'detailed_explanation', 'subject_name', 'subtopic', 'learning_material',
    'practice_questions', 'source_links', 'ai_provider',
    'created_at', 'updated_at',
  ]),
  exam_security_policies: new Set([
    'id', 'exam_schedule_id', 'max_tab_violations', 'max_fullscreen_violations',
    'require_fullscreen', 'enable_devtools_guard', 'allow_navigation_restrictions',
    'allow_clipboard_restrictions', 'session_idle_timeout_minutes',
    'network_grace_period_seconds', 'auto_submit_on_violation',
    'suspicious_activity_threshold', 'retention_days', 'updated_by',
    'created_at', 'updated_at',
  ]),
  exam_security_sessions: new Set([
    'id', 'attempt_id', 'assignment_id', 'student_id', 'exam_schedule_id',
    'max_tab_violations', 'max_fullscreen_violations', 'tab_violation_count',
    'fullscreen_violation_count', 'total_violation_count', 'warning_stage',
    'security_status', 'is_terminated', 'termination_reason', 'terminated_at',
    'active_client_token', 'session_signature', 'device_fingerprint',
    'browser_capabilities', 'session_expires_at', 'concurrent_block_count',
    'network_interruptions_count', 'last_network_lost_at',
    'tamper_attempt_count', 'ai_risk_level', 'ai_risk_score',
    'ai_risk_summary', 'ai_analyzed_at', 'last_heartbeat_at',
    'created_at', 'updated_at',
  ]),
  exam_security_events: new Set([
    'id', 'security_session_id', 'attempt_id', 'student_id',
    'exam_schedule_id', 'event_key', 'event_type', 'counts_as_tab_strike',
    'counts_as_fullscreen_strike', 'warning_number', 'details',
    'occurred_at', 'created_at',
  ]),
  exam_security_alerts: new Set([
    'id', 'exam_schedule_id', 'attempt_id', 'student_id', 'alert_type',
    'severity', 'title', 'message', 'alert_dedupe_key', 'status',
    'acknowledged_by', 'acknowledged_at', 'metadata', 'created_at', 'updated_at',
  ]),
  exam_security_rate_limits: new Set([
    'id', 'scope_key', 'window_start', 'request_count', 'updated_at',
  ]),
  exam_auth_security_events: new Set([
    'id', 'identifier_hint', 'portal_type', 'incident_type', 'attempt_count',
    'details', 'occurred_at',
  ]),
};

const STAFF_ONLY_SELECT_TABLES = new Set([
  'questions',
  'audit_logs',
  'result_publications',
  'ai_subject_materials',
  'ai_generation_jobs',
  'ai_generated_questions',
  'ai_question_metadata',
  'exam_security_policies',
  'exam_security_alerts',
  'exam_security_rate_limits',
  'exam_auth_security_events',
]);

function getTableColumns(_db, tableName) {
  const cols = TABLE_COLUMNS[tableName];
  if (!cols) {
    const err = new Error(`Access denied for table "${tableName}".`);
    err.statusCode = 403;
    throw err;
  }
  return cols;
}

function assertValidCol(validCols, col) {
  const clean = String(col || '').trim();
  if (!validCols.has(clean)) {
    const err = new Error(`Invalid column "${clean}".`);
    err.statusCode = 400;
    throw err;
  }
  return clean;
}

function parseValueToken(raw) {
  const val = String(raw ?? '');
  if (val === 'true') return 1;
  if (val === 'false') return 0;
  if (val === 'null') return null;
  return val;
}

function compilePredicate(filter, validCols, params) {
  const col = assertValidCol(validCols, filter.column);
  const op = String(filter.op || 'eq').toLowerCase();

  if (op === 'eq') {
    const val = parseValueToken(filter.value);
    if (val === null) return `"${col}" IS NULL`;
    params.push(val);
    return `"${col}" = ?`;
  }
  if (op === 'neq') {
    const val = parseValueToken(filter.value);
    if (val === null) return `"${col}" IS NOT NULL`;
    params.push(val);
    return `"${col}" <> ?`;
  }
  if (op === 'is') {
    const val = parseValueToken(filter.value);
    if (val === null) return `"${col}" IS NULL`;
    params.push(val);
    return `"${col}" = ?`;
  }
  if (op === 'in') {
    const list = Array.isArray(filter.value) ? filter.value : [];
    if (list.length === 0) return '1 = 0';
    const placeholders = list.map(() => '?').join(', ');
    for (const item of list) {
      params.push(parseValueToken(item));
    }
    return `"${col}" IN (${placeholders})`;
  }
  if (op === 'ilike') {
    params.push(String(filter.value || ''));
    return `LOWER("${col}") LIKE LOWER(?)`;
  }

  const err = new Error(`Unsupported query operator "${op}".`);
  err.statusCode = 400;
  throw err;
}

function compileWhereClause({ tableName, filters = [], orExpr = '', caller, validCols, isMutation = false }) {
  const clauses = [];
  const params = [];

  if (!caller?.user?.id) {
    const err = new Error('Authentication required.');
    err.statusCode = 401;
    throw err;
  }

  // Server-enforced row-level ownership & RBAC predicates
  if (!caller.isStaff) {
    if (isMutation) {
      const err = new Error('Forbidden: staff permissions required for direct table writes.');
      err.statusCode = 403;
      throw err;
    }

    if (STAFF_ONLY_SELECT_TABLES.has(tableName)) {
      const err = new Error(`Forbidden: restricted table "${tableName}".`);
      err.statusCode = 403;
      throw err;
    }

    if (tableName === 'user_roles' || tableName === 'students' || tableName === 'staff_profiles') {
      clauses.push('"user_id" = ?');
      params.push(caller.user.id);
    } else if (tableName === 'exam_results') {
      clauses.push('"student_id" = ? AND "result_status" = \'published\'');
      params.push(caller.studentId || '__none__');
    } else if (
      tableName === 'student_assignments' ||
      tableName === 'quiz_attempts' ||
      tableName === 'exam_security_sessions' ||
      tableName === 'exam_security_events' ||
      tableName === 'ai_post_exam_learning_guides'
    ) {
      clauses.push('"student_id" = ?');
      params.push(caller.studentId || '__none__');
    } else {
      const err = new Error(`Forbidden: table "${tableName}" requires RPC access.`);
      err.statusCode = 403;
      throw err;
    }
  }

  for (const filter of filters) {
    clauses.push(compilePredicate(filter, validCols, params));
  }

  if (orExpr && String(orExpr).trim()) {
    const parts = String(orExpr)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const orClauses = [];
    for (const part of parts) {
      const firstDot = part.indexOf('.');
      const secondDot = part.indexOf('.', firstDot + 1);
      if (firstDot <= 0 || secondDot <= firstDot) continue;
      const col = part.slice(0, firstDot);
      const op = part.slice(firstDot + 1, secondDot);
      const val = part.slice(secondDot + 1);
      orClauses.push(compilePredicate({ column: col, op, value: val }, validCols, params));
    }
    if (orClauses.length > 0) {
      clauses.push(`(${orClauses.join(' OR ')})`);
    }
  }

  return {
    whereSql: clauses.length > 0 ? ` WHERE ${clauses.join(' AND ')}` : '',
    params,
  };
}

export async function runTableQuery(db, caller, request = {}) {
  const tableName = String(request.table || '').trim();
  const validCols = getTableColumns(db, tableName);

  const selectColsRaw = String(request.columns || '*').trim();
  let selectSql = '*';
  if (selectColsRaw && selectColsRaw !== '*') {
    const cols = selectColsRaw
      .split(',')
      .map((c) => c.trim())
      .filter(Boolean)
      .map((c) => `"${assertValidCol(validCols, c)}"`);
    if (cols.length > 0) {
      selectSql = cols.join(', ');
    }
  }

  const { whereSql, params } = compileWhereClause({
    tableName,
    filters: request.filters || [],
    orExpr: request.or || '',
    caller,
    validCols,
    isMutation: false,
  });

  let orderSql = '';
  if (Array.isArray(request.orders) && request.orders.length > 0) {
    const orderParts = request.orders.map((ord) => {
      const col = assertValidCol(validCols, ord.column);
      const dir = ord.ascending === false ? 'DESC' : 'ASC';
      if (ord.nullsFirst === false) {
        return `("${col}" IS NULL) ASC, "${col}" ${dir}`;
      }
      if (ord.nullsFirst === true) {
        return `("${col}" IS NULL) DESC, "${col}" ${dir}`;
      }
      return `"${col}" ${dir}`;
    });
    orderSql = ` ORDER BY ${orderParts.join(', ')}`;
  }

  let limitSql = '';
  if (request.limit !== undefined && request.limit !== null) {
    const lim = Math.max(1, Math.min(5000, Number(request.limit) || 100));
    limitSql = ` LIMIT ${lim}`;
  }

  const sql = `SELECT ${selectSql} FROM "${tableName}"${whereSql}${orderSql}${limitSql}`;
  const rawRows = await db.all(sql, ...params);
  const rows = hydrateRows(rawRows);

  if (request.maybeSingle) {
    return rows[0] ?? null;
  }
  if (request.single) {
    if (rows.length !== 1) {
      const err = new Error(`Expected single row in "${tableName}", found ${rows.length}.`);
      err.statusCode = 406;
      throw err;
    }
    return rows[0];
  }
  return rows;
}

/**
 * Parses PostgREST query string (e.g. `ai_generated_questions?job_id=eq.123&order=set_code.asc`)
 * used inside shared backend AI/security workflow handlers.
 */
function parseRestEndpoint(endpoint) {
  const qIdx = endpoint.indexOf('?');
  const table = qIdx >= 0 ? endpoint.slice(0, qIdx) : endpoint;
  const queryStr = qIdx >= 0 ? endpoint.slice(qIdx + 1) : '';
  const search = new URLSearchParams(queryStr);

  const filters = [];
  const orders = [];
  let columns = '*';
  let limit = null;

  for (const [key, val] of search.entries()) {
    if (key === 'select') {
      columns = val;
    } else if (key === 'limit') {
      limit = Number(val);
    } else if (key === 'order') {
      for (const seg of val.split(',')) {
        const [col, dir] = seg.trim().split('.');
        if (col) {
          orders.push({ column: col, ascending: dir !== 'desc' });
        }
      }
    } else if (key === 'or') {
      continue;
    } else if (val.startsWith('eq.')) {
      filters.push({ column: key, op: 'eq', value: val.slice(3) });
    } else if (val.startsWith('neq.')) {
      filters.push({ column: key, op: 'neq', value: val.slice(4) });
    } else if (val.startsWith('is.')) {
      filters.push({ column: key, op: 'is', value: val.slice(3) });
    } else if (val.startsWith('in.(') && val.endsWith(')')) {
      const inner = val.slice(4, -1);
      const list = inner ? inner.split(',').map((s) => s.trim()) : [];
      filters.push({ column: key, op: 'in', value: list });
    }
  }

  return {
    table,
    columns,
    filters,
    or: search.get('or') || '',
    orders,
    limit,
  };
}

function assertWorkflowWriteAllowed(caller, tableName) {
  if (!caller?.user?.id) {
    const err = new Error('Authentication required.');
    err.statusCode = 401;
    throw err;
  }
  if (caller.isStaff) return;
  if (tableName === 'ai_post_exam_learning_guides' && caller.studentId) return;

  const err = new Error(`Forbidden: staff privileges required to mutate "${tableName}".`);
  err.statusCode = 403;
  throw err;
}

export function createWorkflowRestBridge(db, caller, executeRpcFn) {
  return {
    rpc: async (fnName, params = {}) => executeRpcFn(db, caller, fnName, params),

    select: async (endpoint) => {
      const parsed = parseRestEndpoint(endpoint);
      return runTableQuery(db, caller, parsed);
    },

    insert: async (tableName, rowsInput, { upsert = false, onConflict = '' } = {}) => {
      const validCols = getTableColumns(db, tableName);
      assertWorkflowWriteAllowed(caller, tableName);

      const rows = Array.isArray(rowsInput) ? rowsInput : [rowsInput];
      if (rows.length === 0) return [];

      const ts = nowIso();
      return db.tx(async (tx) => {
        const inserted = [];
        for (const rawRow of rows) {
          const row = { ...rawRow };
          if (validCols.has('id') && !row.id) row.id = generateUuid();
          if (validCols.has('created_at') && !row.created_at) row.created_at = ts;
          if (validCols.has('updated_at')) row.updated_at = ts;
          if (!caller.isStaff && tableName === 'ai_post_exam_learning_guides') {
            row.student_id = caller.studentId;
          }

          const keys = Object.keys(row).filter((k) => validCols.has(k));
          const colNames = keys.map((k) => `"${k}"`).join(', ');
          const placeholders = keys.map(() => '?').join(', ');
          const values = keys.map((k) => serializeValue(k, row[k]));

          let sql = `INSERT INTO "${tableName}" (${colNames}) VALUES (${placeholders})`;
          if (upsert && onConflict) {
            const conflictCols = onConflict
              .split(',')
              .map((c) => `"${assertValidCol(validCols, c)}"`)
              .join(', ');
            const updateCols = keys
              .filter((k) => k !== 'id' && k !== 'created_at')
              .map((k) => `"${k}" = excluded."${k}"`)
              .join(', ');
            sql += ` ON CONFLICT (${conflictCols}) DO UPDATE SET ${updateCols}`;
          }
          sql += ' RETURNING *';

          const outRow = await tx.get(sql, ...values);
          inserted.push(...hydrateRows([outRow]));
        }
        return inserted;
      });
    },

    update: async (endpoint, patch) => {
      const parsed = parseRestEndpoint(endpoint);
      const validCols = getTableColumns(db, parsed.table);
      assertWorkflowWriteAllowed(caller, parsed.table);

      const patchCopy = { ...(patch || {}) };
      if (validCols.has('updated_at')) {
        patchCopy.updated_at = nowIso();
      }
      const patchKeys = Object.keys(patchCopy).filter((k) => validCols.has(k) && k !== 'id');
      if (patchKeys.length === 0) return [];

      const setSql = patchKeys.map((k) => `"${k}" = ?`).join(', ');
      const setParams = patchKeys.map((k) => serializeValue(k, patchCopy[k]));

      const { whereSql, params } = compileWhereClause({
        tableName: parsed.table,
        filters: parsed.filters,
        orExpr: parsed.or,
        caller,
        validCols,
        isMutation: true,
      });

      const sql = `UPDATE "${parsed.table}" SET ${setSql}${whereSql} RETURNING *`;
      const rows = await db.all(sql, ...setParams, ...params);
      return hydrateRows(rows);
    },

    remove: async (endpoint) => {
      const parsed = parseRestEndpoint(endpoint);
      const validCols = getTableColumns(db, parsed.table);
      assertWorkflowWriteAllowed(caller, parsed.table);

      const { whereSql, params } = compileWhereClause({
        tableName: parsed.table,
        filters: parsed.filters,
        orExpr: parsed.or,
        caller,
        validCols,
        isMutation: true,
      });

      const sql = `DELETE FROM "${parsed.table}"${whereSql} RETURNING *`;
      const rows = await db.all(sql, ...params);
      return hydrateRows(rows);
    },
  };
}
