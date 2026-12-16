/**
 * Self-contained local SQLite persistence layer built on Node.js built-in node:sqlite.
 * Automatically initializes all relational tables, indexes, and initial question paper sets
 * on startup without requiring external databases or manual SQL scripts.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { DatabaseSync } from 'node:sqlite';

const DB_INSTANCES = new Map();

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

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS app_users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  account_type TEXT NOT NULL DEFAULT 'student' CHECK (account_type IN ('student', 'staff')),
  is_active INTEGER NOT NULL DEFAULT 1,
  last_login_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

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
  roll_number TEXT NOT NULL UNIQUE COLLATE NOCASE,
  full_name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  status TEXT NOT NULL DEFAULT 'approved' CHECK (status IN ('pending_approval', 'approved', 'rejected', 'suspended')),
  status_reason TEXT,
  verified_by TEXT REFERENCES app_users(id) ON DELETE SET NULL,
  verified_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_students_status ON students (status);

CREATE TABLE IF NOT EXISTS staff_profiles (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE REFERENCES app_users(id) ON DELETE CASCADE,
  staff_code TEXT NOT NULL UNIQUE COLLATE NOCASE,
  full_name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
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

CREATE TABLE IF NOT EXISTS quiz_sets (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE COLLATE NOCASE,
  title TEXT NOT NULL UNIQUE COLLATE NOCASE,
  description TEXT,
  total_questions INTEGER NOT NULL DEFAULT 20,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_by TEXT REFERENCES app_users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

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
  total_marks REAL NOT NULL DEFAULT 20,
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
  marks_obtained REAL NOT NULL DEFAULT 0,
  total_marks REAL NOT NULL DEFAULT 20,
  percentage REAL NOT NULL DEFAULT 0,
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
  previous_marks REAL,
  new_marks REAL,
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
  alert_dedupe_key TEXT NOT NULL,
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
    title: 'Question Paper Set A',
    description: 'Primary Set A — 20 multiple-choice questions.',
    total_questions: 20,
  },
  {
    code: 'SET_B',
    title: 'Question Paper Set B',
    description: 'Primary Set B — 20 multiple-choice questions.',
    total_questions: 20,
  },
  {
    code: 'SET_C',
    title: 'Question Paper Set C',
    description: 'Primary Set C — 20 multiple-choice questions.',
    total_questions: 20,
  },
];

function bootstrapInitialData(db) {
  const ts = nowIso();

  const insertSetStmt = db.prepare(
    `INSERT OR IGNORE INTO quiz_sets (id, code, title, description, total_questions, is_active, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
  );
  for (const s of DEFAULT_QUIZ_SETS) {
    insertSetStmt.run(generateUuid(), s.code, s.title, s.description, s.total_questions, ts, ts);
  }

  // Bootstrap configured primary Super Admin account cleanly without storing plaintext passwords
  const superEmail = String(process.env.SUPER_ADMIN_EMAIL || 'karthikhruth@gmail.com')
    .trim()
    .toLowerCase();
  const superPass = String(process.env.SUPER_ADMIN_PASSWORD || 'Karthik90@');

  const existingSuper = db
    .prepare('SELECT id FROM app_users WHERE email = ? LIMIT 1')
    .get(superEmail);

  if (!existingSuper) {
    const uid = generateUuid();
    db.prepare(
      `INSERT INTO app_users (id, email, password_hash, account_type, is_active, created_at, updated_at)
       VALUES (?, ?, ?, 'staff', 1, ?, ?)`,
    ).run(uid, superEmail, hashPassword(superPass), ts, ts);

    db.prepare(
      `INSERT INTO user_roles (id, user_id, role, is_active, assigned_by, created_at, updated_at)
       VALUES (?, ?, 'super_admin', 1, ?, ?, ?)`,
    ).run(generateUuid(), uid, uid, ts, ts);

    db.prepare(
      `INSERT OR IGNORE INTO staff_profiles
       (id, user_id, staff_code, full_name, email, department, requested_role, assigned_role, status, status_reason, reviewed_by, reviewed_at, created_at, updated_at)
       VALUES (?, ?, 'SUPERADMIN', 'Primary Administrator', ?, 'Administration', 'admin', 'admin', 'approved', 'Primary Super Admin provisioned locally.', ?, ?, ?, ?)`,
    ).run(generateUuid(), uid, superEmail, uid, ts, ts, ts);
  }
}

export function getDbPath(customPath = '') {
  const configured = String(customPath || process.env.EXAMTRACK_DB_PATH || '').trim();
  if (configured) {
    return configured;
  }
  return path.join(process.cwd(), 'data', 'examtrack.db');
}

export function getSqliteDb(customPath = '') {
  const dbPath = getDbPath(customPath);
  if (DB_INSTANCES.has(dbPath)) {
    return DB_INSTANCES.get(dbPath);
  }

  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec('PRAGMA synchronous = NORMAL;');
  db.exec(SCHEMA_SQL);
  bootstrapInitialData(db);

  if (dbPath !== ':memory:') {
    DB_INSTANCES.set(dbPath, db);
  }
  return db;
}

export function runInTransaction(db, fn) {
  db.exec('BEGIN IMMEDIATE;');
  try {
    const result = fn();
    db.exec('COMMIT;');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // Ignore rollback errors after connection failures
    }
    throw err;
  }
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
    if (BOOLEAN_COLUMNS.has(k) && (v === 0 || v === 1)) {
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
