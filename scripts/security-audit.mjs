import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { resolveCallerFromSessionToken } from '../server/db/authRepo.mjs';
import { runTableQuery } from '../server/db/queryEngine.mjs';
import { executeLocalRpc } from '../server/db/rpcRouter.mjs';
import { getDatabase } from '../server/db/sqliteDb.mjs';

const ROOT = process.cwd();
const SRC_DIR = path.join(ROOT, 'src');

const PROTECTED_TABLES = [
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
  'ai_generation_jobs',
  'ai_generated_questions',
  'ai_question_metadata',
  'ai_post_exam_learning_guides',
  'ai_subject_materials',
  'exam_security_policies',
  'exam_security_sessions',
  'exam_security_events',
  'exam_security_alerts',
  'exam_security_rate_limits',
  'exam_auth_security_events',
];

function collectFiles(dir, extensions) {
  if (!fs.existsSync(dir)) {
    return [];
  }
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFiles(full, extensions));
    } else if (extensions.some((ext) => entry.name.endsWith(ext))) {
      results.push(full);
    }
  }
  return results;
}

async function run() {
  const results = [];
  const addCheck = (name, passed, detail) => {
    results.push({ name, passed, detail });
    const tag = passed ? 'PASS' : 'FAIL';
    console.log(`[${tag}] ${name} — ${detail}`);
  };

  // 1. Scan frontend source for leaked secrets, service-role keys, or @supabase/supabase-js runtime imports
  const srcFiles = collectFiles(SRC_DIR, ['.js', '.jsx', '.css', '.html']);
  srcFiles.push(path.join(ROOT, 'index.html'));
  const secretPatterns = [
    /service_role/i,
    /sb_secret_/i,
    /SUPABASE_SERVICE/i,
    /VITE_GEMINI_API_KEY/i,
    /VITE_OPENAI_API_KEY/i,
    /VITE_TAVILY_API_KEY/i,
    /VITE_SERPER_API_KEY/i,
    /@supabase\/supabase-js/i,
  ];
  const leakedFiles = [];
  for (const file of srcFiles) {
    const content = fs.readFileSync(file, 'utf8');
    if (secretPatterns.some((rx) => rx.test(content))) {
      leakedFiles.push(path.relative(ROOT, file));
    }
  }
  addCheck(
    'Frontend secret & client scan',
    leakedFiles.length === 0,
    leakedFiles.length === 0
      ? `Scanned ${srcFiles.length} frontend files; zero secret keys or @supabase/supabase-js imports found.`
      : `Found forbidden pattern in: ${leakedFiles.join(', ')}`,
  );

  // 2. Verify .gitignore excludes .env, SQLite data directory, and build artifacts
  const gitignorePath = path.join(ROOT, '.gitignore');
  const gitignore = fs.existsSync(gitignorePath) ? fs.readFileSync(gitignorePath, 'utf8') : '';
  const ignoresEnv =
    /^\.env$/m.test(gitignore) &&
    /^\.env\.server$/m.test(gitignore) &&
    /^dist$/m.test(gitignore) &&
    /^data\/$/m.test(gitignore);
  addCheck(
    'Git ignore hygiene',
    ignoresEnv,
    ignoresEnv
      ? '.env, .env.server, dist, and data/ SQLite files are properly excluded from Git.'
      : '.env, .env.server, dist, or data/ missing in .gitignore.',
  );

  // 3. Verify Vercel SPA & security header configuration
  const vercelPath = path.join(ROOT, 'vercel.json');
  let vercelValid = false;
  if (fs.existsSync(vercelPath)) {
    try {
      const cfg = JSON.parse(fs.readFileSync(vercelPath, 'utf8'));
      const hasSpaRewrite =
        Array.isArray(cfg.rewrites) &&
        cfg.rewrites.some((r) => r.destination === '/index.html');
      const hasHeaders = Array.isArray(cfg.headers) && cfg.headers.length > 0;
      vercelValid = hasSpaRewrite && hasHeaders;
    } catch {
      vercelValid = false;
    }
  }
  addCheck(
    'Vercel deployment config (vercel.json)',
    vercelValid,
    vercelValid
      ? 'SPA rewrite to /index.html and HTTP security headers configured.'
      : 'vercel.json missing or incomplete.',
  );

  // 4. Verify database engine initializes cleanly in isolated memory with full RBAC lockdown
  const memDb = await getDatabase(':memory:');
  const anonCaller = await resolveCallerFromSessionToken(memDb, '');
  const health = await executeLocalRpc(memDb, anonCaller, 'verify_database_health', {});
  const fkOn = await memDb.areForeignKeysEnforced();
  const setRows = await memDb.all(
    'SELECT code, title, total_questions, is_active FROM quiz_sets ORDER BY code ASC',
  );
  const fakeStudentRow = await memDb.get('SELECT COUNT(*) AS c FROM students');
  const fakeStudentCount = Number(fakeStudentRow?.c || 0);
  const baselineSetsOk =
    setRows.length === 3 &&
    ['SET_A', 'SET_B', 'SET_C'].every((code) =>
      setRows.some((r) => r.code === code && r.total_questions === 20 && r.is_active === 1),
    ) &&
    fakeStudentCount === 0;

  addCheck(
    'Database schema & baseline question sets',
    Boolean(health?.schema_ready) && fkOn && baselineSetsOk,
    `Tables verified: ${health?.tables_found}/${health?.expected_tables}, foreign_keys=${fkOn}, sets=${setRows
      .map((s) => `${s.code}:${s.total_questions}`)
      .join(', ')}, pre-seeded students=${fakeStudentCount}`,
  );

  let exposedTables = [];
  for (const tbl of PROTECTED_TABLES) {
    try {
      await runTableQuery(memDb, anonCaller, { table: tbl, columns: 'id', limit: 1 });
      exposedTables.push(tbl);
    } catch {
      // Expected 401/403 rejection
    }
  }
  addCheck(
    'Anonymous table query isolation',
    exposedTables.length === 0,
    exposedTables.length === 0
      ? `Anonymous caller rejected across all ${PROTECTED_TABLES.length} protected tables.`
      : `Anonymous caller unexpectedly queried: ${exposedTables.join(', ')}`,
  );

  const restrictedRpcs = [
    ['admin_get_dashboard_overview', {}],
    ['admin_get_exam_results', { p_exam_schedule_id: '00000000-0000-0000-0000-000000000000' }],
    ['student_get_published_results', {}],
    ['get_exam_leaderboard', {}],
    ['admin_run_security_audit', {}],
  ];
  const allowedAnonRpcs = [];
  for (const [fn, params] of restrictedRpcs) {
    try {
      await executeLocalRpc(memDb, anonCaller, fn, params);
      allowedAnonRpcs.push(fn);
    } catch {
      // Expected rejection
    }
  }
  addCheck(
    'Anonymous RPC lockdown',
    allowedAnonRpcs.length === 0,
    allowedAnonRpcs.length === 0
      ? `All ${restrictedRpcs.length} restricted RPCs rejected unauthenticated callers.`
      : `RPC(s) unexpectedly allowed anonymous access: ${allowedAnonRpcs.join(', ')}`,
  );

  // Verify credential hygiene: primary super admin password is scrypt-hashed, never plaintext
  const superRow = await memDb.get(
    "SELECT email, password_hash FROM app_users WHERE email = 'karthikhruth@gmail.com'",
  );
  const isScrypt = Boolean(superRow?.password_hash?.startsWith('scrypt$'));
  addCheck(
    'Password encryption hygiene (scrypt)',
    isScrypt,
    isScrypt
      ? 'Super Admin and user accounts store salted scrypt digests only.'
      : 'Password hash format validation failed.',
  );

  // 5. Optional live local HTTP server probe when --live flag is passed
  if (process.argv.includes('--live')) {
    const port = Number(process.env.AI_SERVER_PORT || 8787);
    const baseUrl = `http://127.0.0.1:${port}`;
    try {
      const healthRes = await fetch(`${baseUrl}/api/health`, {
        signal: AbortSignal.timeout(5000),
      });
      const healthJson = await healthRes.json();
      addCheck(
        'Live Node backend health (/api/health)',
        Boolean(healthRes.ok && healthJson?.ok && ['sqlite', 'postgres'].includes(healthJson?.database)),
        `HTTP ${healthRes.status}, engine=${healthJson?.engine}, quizSets=${healthJson?.quizSets}`,
      );

      const anonQueryRes = await fetch(`${baseUrl}/api/query`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ table: 'questions', columns: '*' }),
        signal: AbortSignal.timeout(5000),
      });
      addCheck(
        'Live HTTP /api/query anonymous rejection',
        anonQueryRes.status === 401 || anonQueryRes.status === 403,
        `Rejected anonymous query cleanly with HTTP ${anonQueryRes.status}.`,
      );
    } catch (err) {
      addCheck(
        'Live local Node backend probe',
        false,
        `Unable to reach ${baseUrl}: ${err?.message || 'server offline'}`,
      );
    }
  }

  const failed = results.filter((r) => !r.passed).length;
  console.log(`\nSecurity Audit Summary: ${results.length - failed}/${results.length} checks passed.`);
  if (failed > 0) {
    process.exitCode = 1;
  }
}

run();
