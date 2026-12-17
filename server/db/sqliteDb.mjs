/**
 * Dual-mode Relational Persistence Layer powered by:
 * 1) Vercel Marketplace Neon Serverless Postgres (`DATABASE_URL` / `POSTGRES_URL`) in production & linked local dev
 * 2) In-memory `node:sqlite` (`:memory:`) lazily imported for isolated offline unit/audit tests
 * Automatically initializes all relational tables, indexes, and initial question paper sets cleanly.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { Pool, types } from '@neondatabase/serverless';
import { attachDatabasePool } from '@vercel/functions';

// Ensure PostgreSQL COUNT(*)/SUM() int8 (OID 20) and NUMERIC (OID 1700) map cleanly to JS numbers
types.setTypeParser(20, (val) => (val === null ? null : Number(val)));
types.setTypeParser(1700, (val) => (val === null ? null : Number(val)));

const PG_ADAPTER_CACHE = new Map();
const SQLITE_ADAPTER_CACHE = new Map();

export function nowIso() {
  return new Date().toISOString();
}

export function generateUuid() {
  return crypto.randomUUID();
}

export function parseJsonSafe(raw, fallback = null) {
  if (raw === null || raw === undefined) return fallback;
  if (typeof raw !== 'string') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function toJsonText(value, fallback = '[]') {
  if (value === null || value === undefined) return fallback;
  if (typeof value === 'string') return value;
  return JSON.stringify(value);
}

export function hashPassword(plainPassword) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(plainPassword), salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPasswordHash(plainPassword, storedHash) {
  const raw = String(storedHash || '');
  if (!raw.startsWith('scrypt$')) {
    return false;
  }
  const parts = raw.split('$');
  if (parts.length !== 3) {
    return false;
  }
  const [, salt, hexDigest] = parts;
  const derived = crypto.scryptSync(String(plainPassword || ''), salt, 64);
  const target = Buffer.from(hexDigest, 'hex');
  if (derived.length !== target.length) {
    return false;
  }
  return crypto.timingSafeEqual(derived, target);
}

export function hashSessionToken(rawToken) {
  return crypto.createHash('sha256').update(String(rawToken || ''), 'utf8').digest('hex');
}

export function generateSessionToken() {
  return crypto.randomBytes(32).toString('hex');
}

/**
 * Translates SQLite-style `?` positional parameters outside quoted literals to PostgreSQL `$1, $2, ...`.
 */
export function toPgSql(sql) {
  let out = '';
  let paramIdx = 0;
  let inSingle = false;
  let inDouble = false;

  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    if (ch === "'" && !inDouble) {
      out += ch;
      if (inSingle && sql[i + 1] === "'") {
        out += sql[i + 1];
        i += 1;
      } else {
        inSingle = !inSingle;
      }
    } else if (ch === '"' && !inSingle) {
      out += ch;
      if (inDouble && sql[i + 1] === '"') {
        out += sql[i + 1];
        i += 1;
      } else {
        inDouble = !inDouble;
      }
    } else if (ch === '?' && !inSingle && !inDouble) {
      paramIdx += 1;
      out += `$${paramIdx}`;
    } else {
      out += ch;
    }
  }
  return out;
}

export const ALL_SCHEMA_TABLES = [
  'app_users',
  'manual_auth_sessions',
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
];

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS app_users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  account_type TEXT NOT NULL DEFAULT 'student' CHECK (account_type IN ('student', 'staff')),
  is_active INTEGER NOT NULL DEFAULT 1,
  last_login_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_app_users_email_ci ON app_users (LOWER(email));

CREATE TABLE IF NOT EXISTS manual_auth_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_manual_auth_sessions_lookup
  ON manual_auth_sessions (user_id, revoked_at, expires_at);

CREATE TABLE IF NOT EXISTS user_roles (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE REFERENCES app_users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'student' CHECK (role IN ('student', 'teacher', 'admin', 'super_admin', 'pending_staff')),
  is_active INTEGER NOT NULL DEFAULT 1,
  deactivated_at TEXT,
  deactivated_by TEXT REFERENCES app_users(id) ON DELETE SET NULL,
  deactivation_reason TEXT,
  assigned_by TEXT REFERENCES app_users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_user_roles_role ON user_roles (role);

CREATE TABLE IF NOT EXISTS students (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE REFERENCES app_users(id) ON DELETE CASCADE,
  roll_number TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'approved' CHECK (status IN ('pending_approval', 'approved', 'rejected', 'suspended')),
  status_reason TEXT,
  verified_by TEXT REFERENCES app_users(id) ON DELETE SET NULL,
  verified_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_students_status ON students (status);
CREATE UNIQUE INDEX IF NOT EXISTS uq_students_roll_number_ci ON students (LOWER(roll_number));
CREATE UNIQUE INDEX IF NOT EXISTS uq_students_email_ci ON students (LOWER(email));

CREATE TABLE IF NOT EXISTS staff_profiles (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE REFERENCES app_users(id) ON DELETE CASCADE,
  staff_code TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  department TEXT,
  requested_role TEXT NOT NULL DEFAULT 'teacher' CHECK (requested_role IN ('teacher', 'admin')),
  assigned_role TEXT CHECK (assigned_role IS NULL OR assigned_role IN ('teacher', 'admin')),
  status TEXT NOT NULL DEFAULT 'pending_approval' CHECK (status IN ('pending_approval', 'approved', 'rejected', 'suspended')),
  status_reason TEXT,
  reviewed_by TEXT REFERENCES app_users(id) ON DELETE SET NULL,
  reviewed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_staff_code_ci ON staff_profiles (LOWER(staff_code));
CREATE UNIQUE INDEX IF NOT EXISTS uq_staff_email_ci ON staff_profiles (LOWER(email));

CREATE TABLE IF NOT EXISTS quiz_sets (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL UNIQUE,
  description TEXT,
  total_questions INTEGER NOT NULL DEFAULT 20,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_by TEXT REFERENCES app_users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_quiz_sets_code_ci ON quiz_sets (LOWER(code));
CREATE UNIQUE INDEX IF NOT EXISTS uq_quiz_sets_title_ci ON quiz_sets (LOWER(title));

CREATE TABLE IF NOT EXISTS questions (
  id TEXT PRIMARY KEY,
  quiz_set_id TEXT NOT NULL REFERENCES quiz_sets(id) ON DELETE CASCADE,
  question_number INTEGER,
  question_text TEXT NOT NULL,
  option_a TEXT NOT NULL,
  option_b TEXT NOT NULL,
  option_c TEXT NOT NULL,
  option_d TEXT NOT NULL,
  correct_option TEXT NOT NULL CHECK (correct_option IN ('A', 'B', 'C', 'D')),
  explanation TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_by TEXT REFERENCES app_users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_questions_quiz_set_id ON questions (quiz_set_id, is_active);

CREATE TABLE IF NOT EXISTS exam_schedules (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT,
  default_quiz_set_id TEXT REFERENCES quiz_sets(id) ON DELETE RESTRICT,
  exam_date TEXT NOT NULL,
  starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL,
  duration_minutes INTEGER NOT NULL DEFAULT 30,
  total_questions INTEGER NOT NULL DEFAULT 20,
  total_marks DOUBLE PRECISION NOT NULL DEFAULT 20,
  is_available INTEGER NOT NULL DEFAULT 0,
  created_by TEXT REFERENCES app_users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS student_assignments (
  id TEXT PRIMARY KEY,
  exam_schedule_id TEXT NOT NULL REFERENCES exam_schedules(id) ON DELETE CASCADE,
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  quiz_set_id TEXT NOT NULL REFERENCES quiz_sets(id) ON DELETE RESTRICT,
  assigned_by TEXT REFERENCES app_users(id) ON DELETE SET NULL,
  assigned_at TEXT NOT NULL,
  is_locked INTEGER NOT NULL DEFAULT 0,
  reassignment_reason TEXT,
  max_attempts INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (exam_schedule_id, student_id)
);

CREATE TABLE IF NOT EXISTS quiz_attempts (
  id TEXT PRIMARY KEY,
  assignment_id TEXT NOT NULL REFERENCES student_assignments(id) ON DELETE CASCADE,
  exam_schedule_id TEXT NOT NULL REFERENCES exam_schedules(id) ON DELETE CASCADE,
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  quiz_set_id TEXT NOT NULL REFERENCES quiz_sets(id) ON DELETE RESTRICT,
  attempt_number INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress', 'submitted', 'auto_submitted', 'expired')),
  question_order TEXT NOT NULL DEFAULT '[]',
  started_at TEXT NOT NULL,
  deadline_at TEXT NOT NULL,
  submitted_at TEXT,
  last_saved_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (assignment_id, attempt_number)
);
CREATE INDEX IF NOT EXISTS idx_quiz_attempts_student ON quiz_attempts (student_id, exam_schedule_id);

CREATE TABLE IF NOT EXISTS student_answers (
  id TEXT PRIMARY KEY,
  attempt_id TEXT NOT NULL REFERENCES quiz_attempts(id) ON DELETE CASCADE,
  question_id TEXT NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  selected_option TEXT CHECK (selected_option IS NULL OR selected_option IN ('A', 'B', 'C', 'D')),
  is_marked_for_review INTEGER NOT NULL DEFAULT 0,
  answered_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (attempt_id, question_id)
);

CREATE TABLE IF NOT EXISTS exam_results (
  id TEXT PRIMARY KEY,
  attempt_id TEXT NOT NULL UNIQUE REFERENCES quiz_attempts(id) ON DELETE CASCADE,
  assignment_id TEXT NOT NULL REFERENCES student_assignments(id) ON DELETE CASCADE,
  exam_schedule_id TEXT NOT NULL REFERENCES exam_schedules(id) ON DELETE CASCADE,
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  quiz_set_id TEXT NOT NULL REFERENCES quiz_sets(id) ON DELETE RESTRICT,
  total_questions INTEGER NOT NULL,
  correct_count INTEGER NOT NULL DEFAULT 0,
  incorrect_count INTEGER NOT NULL DEFAULT 0,
  unanswered_count INTEGER NOT NULL DEFAULT 0,
  marks_obtained DOUBLE PRECISION NOT NULL DEFAULT 0,
  total_marks DOUBLE PRECISION NOT NULL DEFAULT 20,
  percentage DOUBLE PRECISION NOT NULL DEFAULT 0,
  result_status TEXT NOT NULL DEFAULT 'awaiting_verification'
    CHECK (result_status IN ('not_submitted', 'submitted', 'awaiting_verification', 'approved', 'published')),
  submitted_at TEXT,
  evaluated_at TEXT,
  verified_by TEXT REFERENCES app_users(id) ON DELETE SET NULL,
  verified_at TEXT,
  published_by TEXT REFERENCES app_users(id) ON DELETE SET NULL,
  published_at TEXT,
  correction_notes TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS result_publications (
  id TEXT PRIMARY KEY,
  exam_result_id TEXT NOT NULL REFERENCES exam_results(id) ON DELETE CASCADE,
  exam_schedule_id TEXT NOT NULL REFERENCES exam_schedules(id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK (action IN ('approved', 'published', 'unpublished', 'corrected')),
  previous_status TEXT,
  new_status TEXT NOT NULL,
  previous_marks DOUBLE PRECISION,
  new_marks DOUBLE PRECISION,
  notes TEXT,
  acted_by TEXT REFERENCES app_users(id) ON DELETE SET NULL,
  acted_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  actor_user_id TEXT REFERENCES app_users(id) ON DELETE SET NULL,
  actor_role TEXT,
  action TEXT NOT NULL,
  target_table TEXT NOT NULL,
  target_id TEXT,
  old_values TEXT,
  new_values TEXT,
  reason TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_logs_target ON audit_logs (target_table, target_id, created_at);

CREATE TABLE IF NOT EXISTS ai_subject_materials (
  id TEXT PRIMARY KEY,
  subject_label TEXT NOT NULL DEFAULT 'General',
  file_name TEXT NOT NULL,
  mime_type TEXT NOT NULL DEFAULT 'application/pdf',
  extraction_method TEXT NOT NULL DEFAULT 'pdf_stream_parser',
  char_count INTEGER NOT NULL DEFAULT 0,
  chunk_count INTEGER NOT NULL DEFAULT 0,
  concept_summary TEXT,
  extracted_topics TEXT NOT NULL DEFAULT '[]',
  material_chunks TEXT NOT NULL DEFAULT '[]',
  created_by TEXT REFERENCES app_users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_generation_jobs (
  id TEXT PRIMARY KEY,
  exam_topic TEXT NOT NULL,
  subjects TEXT NOT NULL DEFAULT '[]',
  chapters_subtopics TEXT,
  difficulty TEXT NOT NULL DEFAULT 'mixed' CHECK (difficulty IN ('mixed', 'easy', 'medium', 'hard')),
  company_category TEXT,
  additional_instructions TEXT,
  uploaded_materials TEXT NOT NULL DEFAULT '[]',
  extracted_context TEXT,
  research_summary TEXT NOT NULL DEFAULT '{}',
  discovered_sources TEXT NOT NULL DEFAULT '[]',
  research_provider TEXT,
  research_mode TEXT,
  research_warning TEXT,
  selected_material_ids TEXT NOT NULL DEFAULT '[]',
  strict_topic_focus INTEGER NOT NULL DEFAULT 1,
  include_web_research INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'draft',
  progress_percent INTEGER NOT NULL DEFAULT 0,
  error_message TEXT,
  created_by TEXT REFERENCES app_users(id) ON DELETE SET NULL,
  published_by TEXT REFERENCES app_users(id) ON DELETE SET NULL,
  published_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_generated_questions (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES ai_generation_jobs(id) ON DELETE CASCADE,
  set_code TEXT NOT NULL CHECK (set_code IN ('SET_A', 'SET_B', 'SET_C')),
  question_number INTEGER NOT NULL CHECK (question_number BETWEEN 1 AND 20),
  question_text TEXT NOT NULL,
  option_a TEXT NOT NULL,
  option_b TEXT NOT NULL,
  option_c TEXT NOT NULL,
  option_d TEXT NOT NULL,
  correct_option TEXT NOT NULL CHECK (correct_option IN ('A', 'B', 'C', 'D')),
  explanation TEXT NOT NULL,
  subject_name TEXT NOT NULL DEFAULT 'General',
  topic TEXT NOT NULL DEFAULT '',
  subtopic TEXT NOT NULL DEFAULT '',
  difficulty TEXT NOT NULL DEFAULT 'medium' CHECK (difficulty IN ('easy', 'medium', 'hard')),
  question_category TEXT NOT NULL DEFAULT 'conceptual',
  source_references TEXT NOT NULL DEFAULT '[]',
  source_url TEXT,
  learning_references TEXT NOT NULL DEFAULT '[]',
  validation_status TEXT NOT NULL DEFAULT 'verified' CHECK (validation_status IN ('verified', 'flagged')),
  validation_notes TEXT,
  is_admin_edited INTEGER NOT NULL DEFAULT 0,
  edited_by TEXT REFERENCES app_users(id) ON DELETE SET NULL,
  edited_at TEXT,
  published_question_id TEXT REFERENCES questions(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (job_id, set_code, question_number)
);

CREATE TABLE IF NOT EXISTS ai_question_metadata (
  question_id TEXT PRIMARY KEY REFERENCES questions(id) ON DELETE CASCADE,
  job_id TEXT REFERENCES ai_generation_jobs(id) ON DELETE SET NULL,
  ai_generated_question_id TEXT REFERENCES ai_generated_questions(id) ON DELETE SET NULL,
  subject_name TEXT,
  topic TEXT,
  subtopic TEXT,
  difficulty TEXT,
  question_category TEXT,
  source_references TEXT NOT NULL DEFAULT '[]',
  source_url TEXT,
  learning_references TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_post_exam_learning_guides (
  id TEXT PRIMARY KEY,
  exam_result_id TEXT NOT NULL REFERENCES exam_results(id) ON DELETE CASCADE,
  attempt_id TEXT NOT NULL REFERENCES quiz_attempts(id) ON DELETE CASCADE,
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  question_id TEXT NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  selected_option TEXT,
  correct_option TEXT NOT NULL CHECK (correct_option IN ('A', 'B', 'C', 'D')),
  why_incorrect TEXT NOT NULL,
  detailed_explanation TEXT NOT NULL,
  subject_name TEXT,
  subtopic TEXT,
  learning_material TEXT NOT NULL,
  practice_questions TEXT NOT NULL DEFAULT '[]',
  source_links TEXT NOT NULL DEFAULT '[]',
  ai_provider TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (attempt_id, question_id)
);

CREATE TABLE IF NOT EXISTS exam_security_policies (
  id TEXT PRIMARY KEY,
  exam_schedule_id TEXT NOT NULL UNIQUE REFERENCES exam_schedules(id) ON DELETE CASCADE,
  max_tab_violations INTEGER NOT NULL DEFAULT 2,
  max_fullscreen_violations INTEGER NOT NULL DEFAULT 2,
  require_fullscreen INTEGER NOT NULL DEFAULT 1,
  enable_devtools_guard INTEGER NOT NULL DEFAULT 1,
  allow_navigation_restrictions INTEGER NOT NULL DEFAULT 1,
  allow_clipboard_restrictions INTEGER NOT NULL DEFAULT 1,
  session_idle_timeout_minutes INTEGER NOT NULL DEFAULT 15,
  network_grace_period_seconds INTEGER NOT NULL DEFAULT 120,
  auto_submit_on_violation INTEGER NOT NULL DEFAULT 1,
  suspicious_activity_threshold INTEGER NOT NULL DEFAULT 4,
  retention_days INTEGER NOT NULL DEFAULT 180,
  updated_by TEXT REFERENCES app_users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS exam_security_sessions (
  id TEXT PRIMARY KEY,
  attempt_id TEXT NOT NULL UNIQUE REFERENCES quiz_attempts(id) ON DELETE CASCADE,
  assignment_id TEXT NOT NULL REFERENCES student_assignments(id) ON DELETE CASCADE,
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  exam_schedule_id TEXT NOT NULL REFERENCES exam_schedules(id) ON DELETE CASCADE,
  max_tab_violations INTEGER NOT NULL DEFAULT 2,
  max_fullscreen_violations INTEGER NOT NULL DEFAULT 2,
  tab_violation_count INTEGER NOT NULL DEFAULT 0,
  fullscreen_violation_count INTEGER NOT NULL DEFAULT 0,
  total_violation_count INTEGER NOT NULL DEFAULT 0,
  warning_stage INTEGER NOT NULL DEFAULT 0,
  security_status TEXT NOT NULL DEFAULT 'monitoring'
    CHECK (security_status IN ('monitoring', 'warned_1', 'final_warning_2', 'terminated', 'completed_clean')),
  is_terminated INTEGER NOT NULL DEFAULT 0,
  termination_reason TEXT,
  terminated_at TEXT,
  active_client_token TEXT,
  session_signature TEXT,
  device_fingerprint TEXT,
  browser_capabilities TEXT NOT NULL DEFAULT '{}',
  session_expires_at TEXT,
  concurrent_block_count INTEGER NOT NULL DEFAULT 0,
  network_interruptions_count INTEGER NOT NULL DEFAULT 0,
  last_network_lost_at TEXT,
  tamper_attempt_count INTEGER NOT NULL DEFAULT 0,
  ai_risk_level TEXT NOT NULL DEFAULT 'LOW' CHECK (ai_risk_level IN ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL')),
  ai_risk_score INTEGER NOT NULL DEFAULT 0,
  ai_risk_summary TEXT,
  ai_analyzed_at TEXT,
  last_heartbeat_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS exam_security_events (
  id TEXT PRIMARY KEY,
  security_session_id TEXT NOT NULL REFERENCES exam_security_sessions(id) ON DELETE CASCADE,
  attempt_id TEXT NOT NULL REFERENCES quiz_attempts(id) ON DELETE CASCADE,
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  exam_schedule_id TEXT NOT NULL REFERENCES exam_schedules(id) ON DELETE CASCADE,
  event_key TEXT NOT NULL,
  event_type TEXT NOT NULL,
  counts_as_tab_strike INTEGER NOT NULL DEFAULT 0,
  counts_as_fullscreen_strike INTEGER NOT NULL DEFAULT 0,
  warning_number INTEGER NOT NULL DEFAULT 0,
  details TEXT NOT NULL DEFAULT '{}',
  occurred_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (attempt_id, event_key)
);

CREATE TABLE IF NOT EXISTS exam_security_alerts (
  id TEXT PRIMARY KEY,
  exam_schedule_id TEXT REFERENCES exam_schedules(id) ON DELETE CASCADE,
  attempt_id TEXT REFERENCES quiz_attempts(id) ON DELETE CASCADE,
  student_id TEXT REFERENCES students(id) ON DELETE CASCADE,
  alert_type TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'warning',
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  alert_dedupe_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'unread' CHECK (status IN ('unread', 'acknowledged', 'resolved')),
  acknowledged_by TEXT REFERENCES app_users(id) ON DELETE SET NULL,
  acknowledged_at TEXT,
  metadata TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS exam_security_rate_limits (
  id TEXT PRIMARY KEY,
  scope_key TEXT NOT NULL UNIQUE,
  window_start TEXT NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS exam_auth_security_events (
  id TEXT PRIMARY KEY,
  identifier_hint TEXT NOT NULL,
  portal_type TEXT NOT NULL DEFAULT 'student' CHECK (portal_type IN ('student', 'admin')),
  incident_type TEXT NOT NULL DEFAULT 'failed_login',
  attempt_count INTEGER NOT NULL DEFAULT 1,
  details TEXT NOT NULL DEFAULT '{}',
  occurred_at TEXT NOT NULL
);
`;

const DEFAULT_QUIZ_SETS = [
  {
    code: 'SET_A',
    title: 'Set A',
    description: 'Examination Question Paper Set A (20 multiple-choice questions).',
    total_questions: 20,
  },
  {
    code: 'SET_B',
    title: 'Set B',
    description: 'Examination Question Paper Set B (20 multiple-choice questions).',
    total_questions: 20,
  },
  {
    code: 'SET_C',
    title: 'Set C',
    description: 'Examination Question Paper Set C (20 multiple-choice questions).',
    total_questions: 20,
  },
];

async function bootstrapInitialData(db) {
  const ts = nowIso();

  for (const s of DEFAULT_QUIZ_SETS) {
    await db.run(
      `INSERT INTO quiz_sets (id, code, title, description, total_questions, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 1, ?, ?)
       ON CONFLICT (code) DO NOTHING`,
      generateUuid(),
      s.code,
      s.title,
      s.description,
      s.total_questions,
      ts,
      ts,
    );
  }

  // Bootstrap configured primary Super Admin account cleanly without storing plaintext passwords
  const superEmail = String(process.env.SUPER_ADMIN_EMAIL || 'karthikhruth@gmail.com')
    .trim()
    .toLowerCase();
  const superPass = String(process.env.SUPER_ADMIN_PASSWORD || 'Karthik90@');

  const existingSuper = await db.get(
    'SELECT id FROM app_users WHERE LOWER(email) = LOWER(?) LIMIT 1',
    superEmail,
  );

  if (!existingSuper) {
    const uid = generateUuid();
    await db.run(
      `INSERT INTO app_users (id, email, password_hash, account_type, is_active, created_at, updated_at)
       VALUES (?, ?, ?, 'staff', 1, ?, ?)
       ON CONFLICT (email) DO NOTHING`,
      uid,
      superEmail,
      hashPassword(superPass),
      ts,
      ts,
    );

    const createdSuper = await db.get(
      'SELECT id FROM app_users WHERE LOWER(email) = LOWER(?) LIMIT 1',
      superEmail,
    );
    const resolvedUid = createdSuper?.id || uid;

    await db.run(
      `INSERT INTO user_roles (id, user_id, role, is_active, assigned_by, created_at, updated_at)
       VALUES (?, ?, 'super_admin', 1, ?, ?, ?)
       ON CONFLICT (user_id) DO NOTHING`,
      generateUuid(),
      resolvedUid,
      resolvedUid,
      ts,
      ts,
    );

    await db.run(
      `INSERT INTO staff_profiles
       (id, user_id, staff_code, full_name, email, department, requested_role, assigned_role, status, status_reason, reviewed_by, reviewed_at, created_at, updated_at)
       VALUES (?, ?, 'SUPERADMIN', 'Primary Administrator', ?, 'Administration', 'admin', 'admin', 'approved', 'Primary Super Admin provisioned cleanly.', ?, ?, ?, ?)
       ON CONFLICT (user_id) DO NOTHING`,
      generateUuid(),
      resolvedUid,
      superEmail,
      resolvedUid,
      ts,
      ts,
      ts,
    );
  }
}

export function getPostgresConnectionUrl(env = process.env) {
  return String(
    env.DATABASE_URL || env.POSTGRES_URL || env.DATABASE_URL_UNPOOLED || '',
  ).trim();
}

function createPgQueryMethods(queryable, pool, inTx = false, savepointCounter = { n: 0 }) {
  return {
    dialect: 'postgres',
    async get(sql, ...params) {
      const res = await queryable.query(toPgSql(sql), params);
      return res.rows[0];
    },
    async all(sql, ...params) {
      const res = await queryable.query(toPgSql(sql), params);
      return res.rows;
    },
    async run(sql, ...params) {
      const res = await queryable.query(toPgSql(sql), params);
      return { changes: Number(res.rowCount || 0) };
    },
    async exec(sql) {
      await queryable.query(sql);
    },
    async tx(fn) {
      if (inTx) {
        savepointCounter.n += 1;
        const sp = `sp_tx_${savepointCounter.n}`;
        await queryable.query(`SAVEPOINT ${sp}`);
        try {
          const out = await fn(createPgQueryMethods(queryable, pool, true, savepointCounter));
          await queryable.query(`RELEASE SAVEPOINT ${sp}`);
          return out;
        } catch (err) {
          try {
            await queryable.query(`ROLLBACK TO SAVEPOINT ${sp}`);
          } catch {
            // Ignore savepoint rollback errors on closed sockets
          }
          throw err;
        }
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const txAdapter = createPgQueryMethods(client, pool, true, { n: 0 });
        const out = await fn(txAdapter);
        await client.query('COMMIT');
        return out;
      } catch (err) {
        try {
          await client.query('ROLLBACK');
        } catch {
          // Ignore rollback error
        }
        throw err;
      } finally {
        client.release();
      }
    },
    async countTables(tableNames) {
      const res = await queryable.query(
        "SELECT COUNT(*) AS c FROM information_schema.tables WHERE table_schema = 'public' AND table_name = ANY($1)",
        [tableNames],
      );
      return Number(res.rows[0]?.c || 0);
    },
    async areForeignKeysEnforced() {
      return true;
    },
  };
}

async function createPostgresDatabase(connectionString) {
  const pool = new Pool({ connectionString });
  attachDatabasePool(pool);
  const adapter = createPgQueryMethods(pool, pool, false);

  const tableCount = await adapter.countTables(ALL_SCHEMA_TABLES);
  if (tableCount < ALL_SCHEMA_TABLES.length) {
    await adapter.tx(async (tx) => {
      await tx.exec('SELECT pg_advisory_xact_lock(8420911)');
      await tx.exec(SCHEMA_SQL);
      await bootstrapInitialData(tx);
    });
  } else {
    // Fast idempotent sanity check so bootstrap accounts/sets always stay present
    const setCnt = await adapter.get('SELECT COUNT(*) AS c FROM quiz_sets');
    const superEmail = String(process.env.SUPER_ADMIN_EMAIL || 'karthikhruth@gmail.com')
      .trim()
      .toLowerCase();
    const superExists = await adapter.get(
      'SELECT 1 AS ok FROM app_users WHERE LOWER(email) = LOWER(?) LIMIT 1',
      superEmail,
    );
    if (Number(setCnt?.c || 0) < 3 || !superExists) {
      await adapter.tx(async (tx) => {
        await tx.exec('SELECT pg_advisory_xact_lock(8420911)');
        await bootstrapInitialData(tx);
      });
    }
  }

  return adapter;
}

function createSqliteAsyncAdapter(rawDb, state = { inTx: false }) {
  const adapter = {
    dialect: 'sqlite',
    async get(sql, ...params) {
      return rawDb.prepare(sql).get(...params);
    },
    async all(sql, ...params) {
      return rawDb.prepare(sql).all(...params);
    },
    async run(sql, ...params) {
      const info = rawDb.prepare(sql).run(...params);
      return { changes: Number(info?.changes || 0) };
    },
    async exec(sql) {
      rawDb.exec(sql);
    },
    async tx(fn) {
      if (state.inTx) {
        return fn(adapter);
      }
      rawDb.exec('BEGIN IMMEDIATE;');
      state.inTx = true;
      try {
        const result = await fn(adapter);
        rawDb.exec('COMMIT;');
        return result;
      } catch (err) {
        try {
          rawDb.exec('ROLLBACK;');
        } catch {
          // Ignore rollback errors
        }
        throw err;
      } finally {
        state.inTx = false;
      }
    },
    async countTables(tableNames) {
      const placeholders = tableNames.map(() => '?').join(', ');
      const row = rawDb
        .prepare(`SELECT COUNT(*) AS c FROM sqlite_master WHERE type = 'table' AND name IN (${placeholders})`)
        .get(...tableNames);
      return Number(row?.c || 0);
    },
    async areForeignKeysEnforced() {
      return rawDb.prepare('PRAGMA foreign_keys').get()?.foreign_keys === 1;
    },
  };
  return adapter;
}

async function createSqliteDatabase(dbPath) {
  // Dynamic import keeps serverless Vercel bundles free of node:sqlite when Neon Postgres is active
  const { DatabaseSync } = await import('node:sqlite');
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const rawDb = new DatabaseSync(dbPath);
  rawDb.exec('PRAGMA journal_mode = WAL;');
  rawDb.exec('PRAGMA foreign_keys = ON;');
  rawDb.exec('PRAGMA busy_timeout = 5000;');
  rawDb.exec('PRAGMA synchronous = NORMAL;');
  rawDb.exec(SCHEMA_SQL);

  const adapter = createSqliteAsyncAdapter(rawDb);
  await bootstrapInitialData(adapter);
  return adapter;
}

export function getDbPath(customPath = '') {
  const configured = String(customPath || process.env.EXAMTRACK_DB_PATH || '').trim();
  if (configured) {
    return configured;
  }
  const pgUrl = getPostgresConnectionUrl();
  if (pgUrl) {
    return 'vercel-neon-postgres';
  }
  return path.join(process.cwd(), 'data', 'examtrack.db');
}

export async function getDatabase(customPath = '') {
  const cleanCustom = String(customPath || '').trim();

  if (cleanCustom === ':memory:') {
    return createSqliteDatabase(':memory:');
  }

  const envDbPath = String(process.env.EXAMTRACK_DB_PATH || '').trim();
  const forceSqliteFile = cleanCustom.endsWith('.db') || envDbPath === ':memory:' || envDbPath.endsWith('.db');
  const pgUrl = forceSqliteFile ? '' : getPostgresConnectionUrl();

  if (pgUrl) {
    if (!PG_ADAPTER_CACHE.has(pgUrl)) {
      const initPromise = createPostgresDatabase(pgUrl).catch((err) => {
        PG_ADAPTER_CACHE.delete(pgUrl);
        throw err;
      });
      PG_ADAPTER_CACHE.set(pgUrl, initPromise);
    }
    return PG_ADAPTER_CACHE.get(pgUrl);
  }

  const resolvedPath = envDbPath || cleanCustom || path.join(process.cwd(), 'data', 'examtrack.db');
  if (resolvedPath === ':memory:') {
    return createSqliteDatabase(':memory:');
  }
  if (!SQLITE_ADAPTER_CACHE.has(resolvedPath)) {
    const initPromise = createSqliteDatabase(resolvedPath).catch((err) => {
      SQLITE_ADAPTER_CACHE.delete(resolvedPath);
      throw err;
    });
    SQLITE_ADAPTER_CACHE.set(resolvedPath, initPromise);
  }
  return SQLITE_ADAPTER_CACHE.get(resolvedPath);
}

export const getSqliteDb = getDatabase;

export function runInTransaction(db, fn) {
  return db.tx(fn);
}

const BOOLEAN_COLUMNS = new Set([
  'is_active',
  'is_available',
  'is_locked',
  'is_marked_for_review',
  'is_correct',
  'is_terminated',
  'require_fullscreen',
  'enable_devtools_guard',
  'allow_navigation_restrictions',
  'allow_clipboard_restrictions',
  'auto_submit_on_violation',
  'strict_topic_focus',
  'include_web_research',
  'is_admin_edited',
  'counts_as_tab_strike',
  'counts_as_fullscreen_strike',
]);

const JSON_COLUMNS = new Set([
  'old_values',
  'new_values',
  'question_order',
  'subjects',
  'uploaded_materials',
  'research_summary',
  'discovered_sources',
  'selected_material_ids',
  'extracted_topics',
  'material_chunks',
  'source_references',
  'learning_references',
  'practice_questions',
  'source_links',
  'details',
  'metadata',
  'browser_capabilities',
]);

export function hydrateRow(row) {
  if (!row || typeof row !== 'object') return row;
  const out = {};
  for (const [k, v] of Object.entries(row)) {
    if (BOOLEAN_COLUMNS.has(k) && (v === 0 || v === 1 || typeof v === 'boolean')) {
      out[k] = Boolean(v);
    } else if (JSON_COLUMNS.has(k) && typeof v === 'string') {
      out[k] = parseJsonSafe(v, v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

export function hydrateRows(rows = []) {
  return (rows || []).map(hydrateRow);
}

export function serializeValue(col, val) {
  if (val === undefined || val === null) return null;
  if (BOOLEAN_COLUMNS.has(col)) return val ? 1 : 0;
  if (JSON_COLUMNS.has(col) && typeof val === 'object') return JSON.stringify(val);
  if (typeof val === 'boolean') return val ? 1 : 0;
  if (typeof val === 'object') return JSON.stringify(val);
  return val;
}
