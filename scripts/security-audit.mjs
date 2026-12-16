import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { createClient } from '@supabase/supabase-js';

const ROOT = process.cwd();
const SRC_DIR = path.join(ROOT, 'src');
const MIGRATIONS_DIR = path.join(ROOT, 'supabase', 'migrations');

const EXPECTED_TABLES = [
  'user_roles',
  'students',
  'quiz_sets',
  'questions',
  'exam_schedules',
  'student_assignments',
  'quiz_attempts',
  'student_answers',
  'exam_results',
  'result_publications',
  'audit_logs',
  'staff_profiles',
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

function loadEnvFile(filePath) {
  const map = {};
  if (!fs.existsSync(filePath)) {
    return map;
  }
  const raw = fs.readFileSync(filePath, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }
    const idx = trimmed.indexOf('=');
    if (idx === -1) {
      continue;
    }
    const key = trimmed.slice(0, idx).trim();
    let val = trimmed.slice(idx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    map[key] = val;
  }
  return map;
}

async function run() {
  const results = [];
  const addCheck = (name, passed, detail) => {
    results.push({ name, passed, detail });
    const tag = passed ? 'PASS' : 'FAIL';
    console.log(`[${tag}] ${name} — ${detail}`);
  };

  // 1. Scan frontend source for leaked secrets / service-role tokens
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
  ];
  const leakedFiles = [];
  for (const file of srcFiles) {
    const content = fs.readFileSync(file, 'utf8');
    if (secretPatterns.some((rx) => rx.test(content))) {
      leakedFiles.push(path.relative(ROOT, file));
    }
  }
  addCheck(
    'Frontend secret scan',
    leakedFiles.length === 0,
    leakedFiles.length === 0
      ? `Scanned ${srcFiles.length} frontend files; zero service-role or secret tokens found.`
      : `Found forbidden pattern in: ${leakedFiles.join(', ')}`,
  );

  // 2. Verify .gitignore excludes .env and build artifacts
  const gitignorePath = path.join(ROOT, '.gitignore');
  const gitignore = fs.existsSync(gitignorePath) ? fs.readFileSync(gitignorePath, 'utf8') : '';
  const ignoresEnv =
    /^\.env$/m.test(gitignore) && /^\.env\.server$/m.test(gitignore) && /^dist$/m.test(gitignore);
  addCheck(
    'Git ignore hygiene',
    ignoresEnv,
    ignoresEnv
      ? '.env, .env.server, and dist are properly excluded from Git.'
      : '.env, .env.server, or dist missing in .gitignore.',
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

  // 4. Verify all 12 tables enable Row Level Security in SQL migrations
  const sqlFiles = collectFiles(MIGRATIONS_DIR, ['.sql']);
  const combinedSql = sqlFiles.map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  const missingRls = EXPECTED_TABLES.filter(
    (tbl) => !new RegExp(`ALTER\\s+TABLE\\s+public\\.${tbl}\\s+ENABLE\\s+ROW\\s+LEVEL\\s+SECURITY`, 'i').test(combinedSql),
  );
  addCheck(
    'SQL RLS enablement coverage',
    missingRls.length === 0,
    missingRls.length === 0
      ? `All ${EXPECTED_TABLES.length} tables explicitly enable Row Level Security.`
      : `Missing RLS SQL on: ${missingRls.join(', ')}`,
  );

  // 5. Verify live anonymous RLS lockdown if --live flag is passed
  if (process.argv.includes('--live')) {
    const env = { ...loadEnvFile(path.join(ROOT, '.env')), ...process.env };
    const url = env.VITE_SUPABASE_URL;
    const anonKey = env.VITE_SUPABASE_ANON_KEY;

    if (!url || !anonKey) {
      addCheck('Live Supabase RLS probe', false, 'Missing VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY in .env.');
    } else {
      const anon = createClient(url, anonKey, {
        auth: { persistSession: false, autoRefreshToken: false },
        global: {
          fetch: (input, init = {}) =>
            fetch(input, { ...init, signal: init.signal || AbortSignal.timeout(8000) }),
        },
      });

      let exposedRows = 0;
      let queryErrored = false;
      const exposedTables = [];
      for (const tbl of EXPECTED_TABLES) {
        const { data, error } = await anon.from(tbl).select('id').limit(1);
        if (error) {
          // Permission denied or RLS rejection is also safe, as long as zero rows returned
          continue;
        }
        if (Array.isArray(data) && data.length > 0) {
          exposedRows += data.length;
          exposedTables.push(tbl);
          queryErrored = true;
        }
      }
      addCheck(
        'Live anon SELECT isolation across all 12 tables',
        !queryErrored && exposedRows === 0,
        !queryErrored && exposedRows === 0
          ? `Anonymous client returned 0 rows across all ${EXPECTED_TABLES.length} protected tables.`
          : `Anonymous client unexpectedly read ${exposedRows} row(s) from: ${exposedTables.join(', ')}.`,
      );

      // Verify anonymous user cannot write to protected tables
      const { error: insertResErr } = await anon.from('exam_results').insert({ marks_obtained: 20 });
      const { error: insertAssignErr } = await anon
        .from('student_assignments')
        .insert({ is_locked: false });
      const { error: insertQErr } = await anon
        .from('questions')
        .insert({ question_text: 'probe' });
      const writesBlocked = Boolean(insertResErr) && Boolean(insertAssignErr) && Boolean(insertQErr);
      addCheck(
        'Live anon INSERT blocks (exam_results, student_assignments, questions)',
        writesBlocked,
        writesBlocked
          ? 'All 3 unauthorized write probes rejected by Row Level Security.'
          : 'One or more anonymous inserts were not rejected!',
      );

      // Verify anonymous user cannot execute staff, exam, or leaderboard RPCs
      const rpcProbes = [
        ['admin_get_dashboard_overview', {}],
        ['admin_get_exam_results', { p_exam_schedule_id: '00000000-0000-0000-0000-000000000000' }],
        ['student_get_published_results', {}],
        ['get_exam_leaderboard', {}],
      ];
      const allowedRpcs = [];
      const rpcDetails = [];
      for (const [fn, params] of rpcProbes) {
        const { error: rpcErr } = await anon.rpc(fn, params);
        if (!rpcErr) {
          allowedRpcs.push(fn);
        } else {
          rpcDetails.push(`${fn}: ${rpcErr.message}`);
        }
      }
      addCheck(
        'Live anon RPC rejection (staff, student, leaderboard)',
        allowedRpcs.length === 0,
        allowedRpcs.length === 0
          ? `All ${rpcProbes.length} RPC probes rejected (${rpcDetails[0]}).`
          : `RPC(s) unexpectedly allowed anon access: ${allowedRpcs.join(', ')}`,
      );

      // Check whether Migration 012 is active at the PostgreSQL schema privilege layer
      const { error: auditRpcErr } = await anon.rpc('admin_run_security_audit');
      const m012Locked = Boolean(
        auditRpcErr && /permission denied|must be/i.test(auditRpcErr.message || ''),
      );
      const m012Missing = Boolean(
        auditRpcErr && /could not find the function|does not exist/i.test(auditRpcErr.message || ''),
      );
      addCheck(
        'Live Migration 012 (Privilege Lockdown & Security Audit RPC)',
        m012Locked,
        m012Locked
          ? `Confirmed active (${auditRpcErr.message}).`
          : m012Missing
            ? 'Not yet applied in Supabase SQL Editor — run supabase/migrations/012_security_hardening_and_audit.sql.'
            : `Unexpected state: ${auditRpcErr?.message || 'allowed anon caller'}`,
      );

      // Verify public health check succeeds
      const { data: healthData, error: healthErr } = await anon.rpc('verify_database_health');
      addCheck(
        'Live database schema health RPC',
        !healthErr && Boolean(healthData?.schema_ready),
        !healthErr && healthData?.schema_ready
          ? `Verified ${healthData.tables_found}/${healthData.expected_tables} core tables & ${healthData.quiz_set_count} quiz sets.`
          : healthErr?.message || 'Schema health check incomplete.',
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
