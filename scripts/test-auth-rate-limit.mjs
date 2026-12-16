import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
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
import { handleManualAuthRequest } from '../supabase/functions/_shared/manualAuthWorkflow.mjs';
import { extractSessionToken } from '../supabase/functions/_shared/supabaseAuthClient.mjs';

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

  // 2. Duplicate email & roll number error formatting
  const dupEmailErr = buildFormattedAuthError(
    { code: 'email_exists', message: 'User already registered' },
    { checkRollNumber: true },
  );
  assert.equal(dupEmailErr.fieldErrors?.email, 'This Email Address is already registered.');

  const dupRollErr = buildFormattedAuthError(
    { message: 'duplicate key value violates unique constraint "uq_students_roll_number_ci"' },
    { checkRollNumber: true },
  );
  assert.equal(dupRollErr.fieldErrors?.rollNumber, 'This Student Roll Number is already registered.');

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

  // 7. Manual PostgreSQL Auth backend workflow tests (zero Supabase GoTrue /auth/v1/* calls)
  const testEnv = {
    VITE_SUPABASE_URL: 'https://example.supabase.co',
    VITE_SUPABASE_ANON_KEY: 'sb_publishable_test_key',
  };
  const caps = await handleManualAuthRequest({ env: testEnv, body: { action: 'capabilities' } });
  assert.equal(caps.mode, 'postgresql-manual-auth');
  assert.equal(caps.emailVerificationRequired, false);
  assert.equal(caps.supportsRollNumberLogin, true);

  await assert.rejects(
    () =>
      handleManualAuthRequest({
        env: testEnv,
        body: { action: 'register_student', honeypot: 'bot-link' },
      }),
    /Automated submission detected/,
  );

  const sampleToken = 'a'.repeat(64);
  assert.equal(
    extractSessionToken('', `examtrack-web/2.0;session=${sampleToken}`),
    sampleToken,
  );
  assert.equal(extractSessionToken(`Bearer ${sampleToken}`, ''), sampleToken);

  const originalFetch = globalThis.fetch;
  const rpcCalls = [];
  globalThis.fetch = async (url, init = {}) => {
    const urlStr = String(url);
    assert.ok(!urlStr.includes('/auth/v1/'), `Unexpected GoTrue Auth request: ${urlStr}`);
    const body = JSON.parse(init.body || '{}');
    rpcCalls.push({ urlStr, headers: init.headers, body });

    if (urlStr.endsWith('/rest/v1/rpc/manual_register_student')) {
      return new Response(
        JSON.stringify({
          session_token: sampleToken,
          user: { id: 'stu-uuid-1', email: body.p_email },
          account: {
            role: 'student',
            isActive: true,
            student: { roll_number: body.p_roll_number, full_name: body.p_full_name, email: body.p_email, status: 'approved' },
          },
        }),
        { status: 200 },
      );
    }

    if (urlStr.endsWith('/rest/v1/rpc/manual_login_user')) {
      if (body.p_password === 'wrong') {
        return new Response(
          JSON.stringify({ message: 'Invalid credentials. Please check your login details and password.' }),
          { status: 400 },
        );
      }
      return new Response(
        JSON.stringify({
          session_token: sampleToken,
          user: { id: 'stu-uuid-1', email: 'student@college.edu' },
          account: { role: 'student', isActive: true },
        }),
        { status: 200 },
      );
    }

    if (urlStr.endsWith('/rest/v1/rpc/manual_verify_session_token')) {
      return new Response(
        JSON.stringify({
          valid: true,
          user: { id: 'admin-1', email: 'admin@college.edu' },
          account: { role: 'admin', isActive: true },
        }),
        { status: 200 },
      );
    }

    if (urlStr.endsWith('/rest/v1/rpc/is_admin')) {
      return new Response(JSON.stringify(true), { status: 200 });
    }

    if (urlStr.endsWith('/rest/v1/rpc/manual_admin_reset_password')) {
      return new Response(
        JSON.stringify({ updated: true, target_user_id: body.p_target_user_id, sessions_revoked: 2 }),
        { status: 200 },
      );
    }

    return new Response(JSON.stringify({}), { status: 200 });
  };

  try {
    const regOut = await handleManualAuthRequest({
      env: testEnv,
      body: {
        action: 'register_student',
        rollNumber: '24G01A3124',
        fullName: 'Karthik Student',
        email: 'student@college.edu',
        password: 'Password123',
      },
    });
    assert.equal(regOut.session_token, sampleToken);
    assert.equal(regOut.account.role, 'student');

    await assert.rejects(
      () =>
        handleManualAuthRequest({
          env: testEnv,
          body: {
            action: 'login',
            identifier: '24G01A3124',
            password: 'wrong',
            portal: 'student',
          },
        }),
      (err) => err.statusCode === 401 && /Invalid credentials/i.test(err.message),
    );

    const resetOut = await handleManualAuthRequest({
      env: testEnv,
      authHeader: `Bearer ${sampleToken}`,
      body: {
        action: 'admin_reset_password',
        targetUserId: 'stu-uuid-1',
        newPassword: 'NewPassword99',
        reason: 'Manual reset test',
      },
    });
    assert.equal(resetOut.updated, true);
    assert.equal(resetOut.sessions_revoked, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }

  // 8. Static check: zero supabase.auth calls or /auth/v1/user calls left in app runtime code
  const runtimeFiles = [
    ...collectCodeFiles(path.join(process.cwd(), 'src')),
    ...collectCodeFiles(path.join(process.cwd(), 'server')),
    ...collectCodeFiles(path.join(process.cwd(), 'api')),
    ...collectCodeFiles(path.join(process.cwd(), 'supabase', 'functions', '_shared')),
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

  // 9. Verify RegisterPage & migration 019 completeness
  const regSrc = fs.readFileSync(
    path.join(process.cwd(), 'src', 'pages', 'auth', 'RegisterPage.jsx'),
    'utf8',
  );
  assert.ok(regSrc.includes('Approved &amp; Active'));
  assert.ok(regSrc.includes('submitLockRef.current'));
  assert.ok(regSrc.includes('Instant Student Access'));

  const m019 = fs.readFileSync(
    path.join(process.cwd(), 'supabase', 'migrations', '019_manual_postgresql_authentication.sql'),
    'utf8',
  );
  assert.ok(m019.includes('CREATE TABLE IF NOT EXISTS public.app_users'));
  assert.ok(m019.includes('CREATE TABLE IF NOT EXISTS public.manual_auth_sessions'));
  assert.ok(m019.includes('ALTER TABLE public.app_users ENABLE ROW LEVEL SECURITY'));
  assert.ok(m019.includes('ALTER TABLE public.manual_auth_sessions ENABLE ROW LEVEL SECURITY'));
  assert.ok(m019.includes('manual_register_student'));
  assert.ok(m019.includes('manual_login_user'));
  assert.ok(m019.includes('manual_verify_session_token'));
  assert.ok(m019.includes('public.app_uid()'));

  console.log('Manual PostgreSQL Authentication & Guard Tests: ALL 9 TEST SUITES PASSED.');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
