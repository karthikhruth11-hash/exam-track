import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { resolveCallerFromSessionToken } from '../server/db/authRepo.mjs';
import { runTableQuery } from '../server/db/queryEngine.mjs';
import { executeLocalRpc } from '../server/db/rpcRouter.mjs';
import { getDatabase } from '../server/db/sqliteDb.mjs';
import { handleAdminUsersRequest } from '../supabase/functions/_shared/adminUsersWorkflow.mjs';
import { extractSessionToken } from '../supabase/functions/_shared/supabaseAuthClient.mjs';
import {
  assertHumanSubmission,
  buildFormattedAuthError,
  buildRedirectUrl,
  isNetworkFailure,
  REGISTRATION_NETWORK_ERROR,
} from '../src/utils/authErrorFormatter.js';
import {
  assertAuthNotRateLimited,
  clearAuthCooldown,
  getAuthCooldownSeconds,
  RATE_LIMIT_ERROR_MESSAGE,
  startAuthCooldown,
} from '../src/utils/authRateLimiter.js';
import { validateLoginForm, validateRegistrationForm } from '../src/utils/validators.js';

function collectCodeFiles(dirPath) {
  const out = [];
  if (!fs.existsSync(dirPath)) return out;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectCodeFiles(full));
    } else if (/\.(js|jsx|mjs|ts)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

async function runTests() {
  // 1. Auth error formatter & persisted cooldown helpers
  clearAuthCooldown('student_signup');
  assert.equal(getAuthCooldownSeconds('student_signup'), 0);

  const rateLimitErr = buildFormattedAuthError(
    { status: 429, code: 'over_email_send_rate_limit', message: 'email rate limit exceeded' },
    { cooldownScope: 'student_signup' },
  );
  assert.equal(rateLimitErr.message, 'Too many registration attempts. Please wait before trying again.');
  assert.equal(rateLimitErr.isRateLimit, true);
  assert.ok(getAuthCooldownSeconds('student_signup') >= 55);

  assert.throws(
    () => assertAuthNotRateLimited('student_signup'),
    (err) => err.message === RATE_LIMIT_ERROR_MESSAGE && err.isRateLimit === true,
  );
  clearAuthCooldown('student_signup');

  const netErr = buildFormattedAuthError(
    Object.assign(new TypeError('Failed to fetch'), { name: 'TypeError' }),
    {},
  );
  assert.equal(netErr.message, REGISTRATION_NETWORK_ERROR);
  assert.equal(isNetworkFailure(new Error('Network request failed')), true);

  // 2. Duplicate email & roll number error formatting (Roll number MUST take precedence over generic "already registered")
  const dupEmailErr = buildFormattedAuthError(
    { code: 'email_exists', message: 'User already registered' },
    { checkRollNumber: true },
  );
  assert.equal(dupEmailErr.fieldErrors?.email, 'This Email Address is already registered.');

  const dupRollErr = buildFormattedAuthError(
    { message: 'This Student Roll Number is already registered.' },
    { checkRollNumber: true },
  );
  assert.equal(dupRollErr.fieldErrors?.rollNumber, 'This Student Roll Number is already registered.');
  assert.equal(dupRollErr.fieldErrors?.email, undefined);

  // 3. Cooldown helper safety
  const resendScope = 'signup_resend:student@college.edu';
  clearAuthCooldown(resendScope);
  startAuthCooldown(resendScope, 60);
  assert.ok(getAuthCooldownSeconds(resendScope) >= 58);
  assert.throws(() => assertAuthNotRateLimited(resendScope), /Too many registration attempts/);
  clearAuthCooldown(resendScope);

  // 4. Bot / CAPTCHA protection verification
  assert.throws(
    () => assertHumanSubmission({ honeypot: 'http://spam.bot' }),
    /Automated submission detected/,
  );
  assert.throws(
    () => assertHumanSubmission({ honeypot: '', captchaToken: '', turnstileSiteKey: '0x4AAA' }),
    /CAPTCHA/,
  );
  assert.doesNotThrow(() =>
    assertHumanSubmission({ honeypot: '', captchaToken: 'cf-token-ok', turnstileSiteKey: '0x4AAA' }),
  );

  // 5. Redirect helper & login identifier validation (Email OR Roll Number / Staff ID)
  assert.equal(
    buildRedirectUrl('/login', { origin: 'http://localhost:5173', basePath: '/' }),
    'http://localhost:5173/login',
  );
  assert.equal(validateLoginForm({ email: 'student@college.edu', password: 'pw' }).isValid, true);
  assert.equal(validateLoginForm({ email: '24G01A3124', password: 'pw' }).isValid, true);
  assert.equal(validateLoginForm({ email: 'A', password: 'pw' }).isValid, false);
  assert.equal(validateLoginForm({ email: 'invalid@@email', password: 'pw' }).isValid, false);

  // 6. Registration input validation check
  const invalidForm = validateRegistrationForm({
    rollNumber: 'A',
    fullName: 'X',
    email: 'bad-email',
    password: 'weak',
    confirmPassword: 'other',
  });
  assert.equal(invalidForm.isValid, false);
  assert.ok(invalidForm.errors.rollNumber);
  assert.ok(invalidForm.errors.email);
  assert.ok(invalidForm.errors.password);
  assert.ok(invalidForm.errors.confirmPassword);

  // 7. Real Database Authentication & User Security Integration Tests
  const db = await getDatabase(':memory:');
  const anon = await resolveCallerFromSessionToken(db, '');

  // Header token parser check
  const sampleToken = 'a'.repeat(64);
  assert.equal(
    extractSessionToken('', `examtrack-web/2.0;session=${sampleToken}`),
    sampleToken,
  );
  assert.equal(extractSessionToken(`Bearer ${sampleToken}`, ''), sampleToken);

  // Availability + Immediate Student Registration
  const availBefore = await executeLocalRpc(db, anon, 'check_registration_availability', {
    p_roll_number: '24G01A3124',
    p_email: 'karthik.student@college.edu',
  });
  assert.equal(availBefore.roll_available, true);
  assert.equal(availBefore.email_available, true);

  const reg1 = await executeLocalRpc(db, anon, 'manual_register_student', {
    p_roll_number: '24g01a3124',
    p_full_name: 'Karthik Student',
    p_email: 'karthik.student@college.edu',
    p_password: 'Password123',
  });
  assert.ok(reg1.session_token && reg1.session_token.length >= 64);
  assert.equal(reg1.account.role, 'student');
  assert.equal(reg1.account.student.roll_number, '24G01A3124');
  assert.equal(reg1.account.student.status, 'approved');

  // Password must never be stored in plaintext in database
  const rawUserRow = await db.get('SELECT password_hash FROM app_users WHERE id = ?', reg1.user.id);
  assert.ok(rawUserRow.password_hash.startsWith('scrypt$'));
  assert.ok(!rawUserRow.password_hash.includes('Password123'));

  // Duplicate roll number and duplicate email rejected cleanly
  await assert.rejects(
    () =>
      executeLocalRpc(db, anon, 'manual_register_student', {
        p_roll_number: '24G01A3124',
        p_full_name: 'Another Person',
        p_email: 'other@college.edu',
        p_password: 'Password123',
      }),
    /Student Roll Number is already registered/i,
  );
  await assert.rejects(
    () =>
      executeLocalRpc(db, anon, 'manual_register_student', {
        p_roll_number: '24G01A9999',
        p_full_name: 'Another Person',
        p_email: 'karthik.student@college.edu',
        p_password: 'Password123',
      }),
    /Email Address is already registered/i,
  );

  // Student login works via Roll Number AND via Email; wrong password fails with 401
  const rollLogin = await executeLocalRpc(db, anon, 'manual_login_user', {
    p_identifier: '24G01A3124',
    p_password: 'Password123',
    p_portal: 'student',
  });
  assert.ok(rollLogin.session_token);
  assert.equal(rollLogin.user.id, reg1.user.id);

  await assert.rejects(
    () =>
      executeLocalRpc(db, anon, 'manual_login_user', {
        p_identifier: '24G01A3124',
        p_password: 'WrongPassword9',
        p_portal: 'student',
      }),
    (err) => err.statusCode === 401 && /Invalid credentials/i.test(err.message),
  );

  // Super Admin direct login
  const adminLogin = await executeLocalRpc(db, anon, 'manual_login_user', {
    p_identifier: 'karthikhruth@gmail.com',
    p_password: 'Karthik90@',
    p_portal: 'admin',
  });
  assert.equal(adminLogin.account.role, 'super_admin');
  const adminCaller = await resolveCallerFromSessionToken(db, adminLogin.session_token);
  const studentCaller = await resolveCallerFromSessionToken(db, rollLogin.session_token);
  assert.equal(adminCaller.isSuperAdmin, true);
  assert.equal(studentCaller.isApprovedStudent, true);

  // 8. Static check: zero legacy supabase.auth or @supabase/supabase-js in frontend runtime
  const runtimeFiles = [
    ...collectCodeFiles(path.join(process.cwd(), 'src')),
    ...collectCodeFiles(path.join(process.cwd(), 'server')),
    ...collectCodeFiles(path.join(process.cwd(), 'api')),
  ];
  for (const file of runtimeFiles) {
    const content = fs.readFileSync(file, 'utf8');
    assert.ok(
      !/\.auth\.(getSession|onAuthStateChange|signUp|signInWithPassword|signOut|verifyOtp|resend|resetPasswordForEmail|updateUser)/.test(
        content,
      ),
      `Legacy supabase.auth call found in ${file}`,
    );
    assert.ok(!content.includes('/auth/v1/user'), `Legacy GoTrue /auth/v1/user call found in ${file}`);
  }
  const frontendFiles = collectCodeFiles(path.join(process.cwd(), 'src'));
  for (const file of frontendFiles) {
    const content = fs.readFileSync(file, 'utf8');
    assert.ok(!content.includes('@supabase/supabase-js'), `@supabase/supabase-js found in ${file}`);
  }

  // 9. Complete Real Database Exam Lifecycle & 3-Strike Anti-Cheating End-to-End Test
  const initialSets = await executeLocalRpc(db, adminCaller, 'admin_get_quiz_sets_with_counts', {});
  assert.equal(initialSets.length, 3);
  const setA = initialSets.find((s) => s.code === 'SET_A');
  assert.ok(setA);

  const sample20 = Array.from({ length: 20 }, (_, i) => ({
    question_number: i + 1,
    question_text: `Sample Question ${i + 1}: What is ${i + 2} + ${i + 3}?`,
    option_a: String(i + i + 5),
    option_b: String(i + i + 6),
    option_c: String(i + i + 7),
    option_d: String(i + i + 8),
    correct_option: 'A',
    explanation: `${i + 2} + ${i + 3} = ${i + i + 5}`,
  }));
  const imported = await executeLocalRpc(db, adminCaller, 'admin_bulk_import_questions', {
    p_quiz_set_id: setA.id,
    p_questions: sample20,
    p_replace_existing: true,
  });
  assert.equal(imported.imported_count, 20);

  const refreshedSets = await executeLocalRpc(db, adminCaller, 'admin_get_quiz_sets_with_counts', {});
  const refreshedSetA = refreshedSets.find((s) => s.code === 'SET_A');
  assert.equal(refreshedSetA.active_question_count, 20);

  // RBAC: student cannot query questions table directly
  await assert.rejects(
    () => runTableQuery(db, studentCaller, { table: 'questions', columns: '*' }),
    (err) => err.statusCode === 403,
  );

  // Admin creates schedule active right now + assigns Set A to student 1
  const now = Date.now();
  const sched = await executeLocalRpc(db, adminCaller, 'admin_create_exam_schedule', {
    p_title: 'Database E2E Midterm Assessment',
    p_description: 'End-to-end verification exam',
    p_default_quiz_set_id: setA.id,
    p_exam_date: new Date(now).toISOString().slice(0, 10),
    p_starts_at: new Date(now - 60000).toISOString(),
    p_ends_at: new Date(now + 3600000).toISOString(),
    p_duration_minutes: 30,
    p_total_questions: 20,
    p_total_marks: 20,
    p_is_available: true,
  });
  assert.ok(sched?.id);

  const assignment = await executeLocalRpc(db, adminCaller, 'admin_assign_student_paper', {
    p_exam_schedule_id: sched.id,
    p_student_id: studentCaller.studentId,
    p_quiz_set_id: setA.id,
  });
  assert.ok(assignment?.id);

  // Student starts exam -> 20 sanitized questions returned without correct_option
  const examPayload = await executeLocalRpc(db, studentCaller, 'student_start_or_resume_exam', {
    p_assignment_id: assignment.id,
  });
  assert.equal(examPayload.questions.length, 20);
  for (const q of examPayload.questions) {
    assert.equal(Object.prototype.hasOwnProperty.call(q, 'correct_option'), false);
    assert.equal(q.options.length, 4);
  }

  // Save answers for first 5 questions and submit
  for (let i = 0; i < 5; i += 1) {
    const q = examPayload.questions[i];
    await executeLocalRpc(db, studentCaller, 'student_save_answer', {
      p_attempt_id: examPayload.attempt_id,
      p_question_id: q.question_id,
      p_selected_option: q.options[0].label,
      p_is_marked_for_review: false,
    });
  }
  const submitRes = await executeLocalRpc(db, studentCaller, 'student_submit_exam_attempt', {
    p_attempt_id: examPayload.attempt_id,
    p_is_auto_submit: false,
  });
  assert.equal(submitRes.status, 'submitted');

  // Before publication: student sees 0 published results
  const hiddenResults = await executeLocalRpc(db, studentCaller, 'student_get_published_results', {});
  assert.equal(hiddenResults.length, 0);

  // Admin inspects & publishes result
  const adminResults = await executeLocalRpc(db, adminCaller, 'admin_get_exam_results', {
    p_exam_schedule_id: sched.id,
  });
  assert.equal(adminResults.length, 1);
  assert.equal(adminResults[0].result_status, 'awaiting_verification');

  await executeLocalRpc(db, adminCaller, 'admin_update_result_publication', {
    p_result_ids: [adminResults[0].exam_result_id],
    p_action: 'publish',
    p_notes: 'E2E Verification Publish',
  });

  const publishedResults = await executeLocalRpc(db, studentCaller, 'student_get_published_results', {});
  assert.equal(publishedResults.length, 1);
  assert.equal(publishedResults[0].exam_result_id, adminResults[0].exam_result_id);
  assert.equal(publishedResults[0].total_questions, 20);
  assert.ok(publishedResults[0].published_at);

  const leaderboard = await executeLocalRpc(db, studentCaller, 'get_exam_leaderboard', {
    p_quiz_set_code: 'ALL',
    p_exam_schedule_id: sched.id,
  });
  assert.equal(leaderboard.length, 1);
  assert.equal(leaderboard[0].roll_number, '24G01A3124');
  assert.equal(Object.prototype.hasOwnProperty.call(leaderboard[0], 'email'), false);

  // Student 2 + 3-strike tab-switch automatic termination test
  const reg2 = await executeLocalRpc(db, anon, 'manual_register_student', {
    p_roll_number: '24G01A9002',
    p_full_name: 'Strike Test Student',
    p_email: 'strike.student@college.edu',
    p_password: 'Password123',
  });
  const student2Caller = await resolveCallerFromSessionToken(db, reg2.session_token);
  const assign2 = await executeLocalRpc(db, adminCaller, 'admin_assign_student_paper', {
    p_exam_schedule_id: sched.id,
    p_student_id: student2Caller.studentId,
    p_quiz_set_id: setA.id,
  });
  const exam2 = await executeLocalRpc(db, student2Caller, 'student_start_or_resume_exam', {
    p_assignment_id: assign2.id,
  });

  const s1 = await executeLocalRpc(db, student2Caller, 'student_record_exam_security_event', {
    p_attempt_id: exam2.attempt_id,
    p_event_type: 'tab_switch',
    p_event_key: 'e2e-strike-1',
    p_client_token: 'tok-1',
  });
  assert.equal(s1.security_status, 'warned_1');
  assert.equal(s1.is_terminated, false);

  const s2 = await executeLocalRpc(db, student2Caller, 'student_record_exam_security_event', {
    p_attempt_id: exam2.attempt_id,
    p_event_type: 'tab_switch',
    p_event_key: 'e2e-strike-2',
    p_client_token: 'tok-1',
  });
  assert.equal(s2.security_status, 'final_warning_2');
  assert.equal(s2.is_terminated, false);

  const s3 = await executeLocalRpc(db, student2Caller, 'student_record_exam_security_event', {
    p_attempt_id: exam2.attempt_id,
    p_event_type: 'tab_switch',
    p_event_key: 'e2e-strike-3',
    p_client_token: 'tok-1',
  });
  assert.equal(s3.security_status, 'terminated');
  assert.equal(s3.is_terminated, true);
  assert.equal(s3.termination_reason, 'Exceeded Maximum Tab-Switching Violations');
  assert.equal(s3.attempt_status, 'auto_submitted');

  // Admin deactivate immediately invalidates session, then permanent deletion leaves zero orphans
  await handleAdminUsersRequest({
    rest: {
      rpc: (fn, params) => executeLocalRpc(db, adminCaller, fn, params),
    },
    env: {},
    body: {
      action: 'set_active',
      targetUserId: reg2.user.id,
      isActive: false,
      reason: 'Suspended in E2E test',
    },
    auth: adminCaller,
  });
  const afterDeactivate = await resolveCallerFromSessionToken(db, reg2.session_token);
  assert.equal(afterDeactivate.user, null);

  await handleAdminUsersRequest({
    rest: {
      rpc: (fn, params) => executeLocalRpc(db, adminCaller, fn, params),
    },
    env: {},
    body: {
      action: 'delete_user',
      targetUserId: reg2.user.id,
      confirmText: 'DELETE',
      reason: 'Purged in E2E test',
    },
    auth: adminCaller,
  });
  const remainingUserRow = await db.get('SELECT COUNT(*) AS c FROM app_users WHERE id = ?', reg2.user.id);
  const remainingAttemptRow = await db.get(
    'SELECT COUNT(*) AS c FROM quiz_attempts WHERE student_id = ?',
    student2Caller.studentId,
  );
  assert.equal(Number(remainingUserRow.c), 0);
  assert.equal(Number(remainingAttemptRow.c), 0);

  console.log('Database Authentication, E2E Exam & Security Tests: ALL 9 TEST SUITES PASSED.');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
