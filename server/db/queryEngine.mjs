/**
 * Parameterized, RBAC-enforced SQLite table query engine supporting both:
 * 1) Frontend structured query requests (from localDbClient .from(...))
 * 2) Backend workflow REST query strings (from aiQuizWorkflow, aiAnswerMentorWorkflow, aiSecurityAnalyzerWorkflow)
 */
import {
  generateUuid,
  hydrateRows,
  nowIso,
  serializeValue,
} from './sqliteDb.mjs';

const ALLOWED_TABLES = new Set([
  'user_roles',
  'students',
  'staff_profiles',
  'quiz_sets',
  'questions',
  'exam_schedules',
  'student_assignments',
  'quiz_attempts',
  'student_answers',
  'exam_results',
  'result_publications',
  'audit_logs',
  'ai_subject_materials',
  'ai_generation_jobs',
  'ai_generated_questions',
  'ai_question_metadata',
  'ai_post_exam_learning_guides',
  'exam_security_policies',
  'exam_security_sessions',
  'exam_security_events',
  'exam_security_alerts',
  'exam_security_rate_limits',
  'exam_auth_security_events',
]);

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

const TABLE_COLUMNS_CACHE = new Map();

function getTableColumns(db, tableName) {
  if (!ALLOWED_TABLES.has(tableName)) {
    const err = new Error(`Access denied for table "${tableName}".`);
    err.statusCode = 403;
    throw err;
  }
  if (TABLE_COLUMNS_CACHE.has(tableName)) {
    return TABLE_COLUMNS_CACHE.get(tableName);
  }
  const cols = new Set(
    db.prepare(`PRAGMA table_info(${tableName})`).all().map((c) => c.name),
  );
  TABLE_COLUMNS_CACHE.set(tableName, cols);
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

export function runTableQuery(db, caller, request = {}) {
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
  const rows = hydrateRows(db.prepare(sql).all(...params));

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
  // Students may write their own post-exam learning guides when triggered from aiAnswerMentorWorkflow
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

        const outRow = db.prepare(sql).get(...values);
        inserted.push(...hydrateRows([outRow]));
      }

      return inserted;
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
      const rows = db.prepare(sql).all(...setParams, ...params);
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
      const rows = db.prepare(sql).all(...params);
      return hydrateRows(rows);
    },
  };
}
