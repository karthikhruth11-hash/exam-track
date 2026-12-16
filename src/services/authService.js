import {
  clearManualSession,
  getManualSession,
  getManualSessionToken,
  setManualSession,
} from '@/lib/manualSessionStorage';
import { ensureSupabaseClient, tryInvokeApiRoute } from '@/services/aiBackendClient';
import {
  assertHumanSubmission,
  buildFormattedAuthError,
  buildRedirectUrl,
  isNetworkFailure,
  REGISTRATION_NETWORK_ERROR,
} from '@/utils/authErrorFormatter';
import {
  normalizeEmail,
  normalizeFullName,
  normalizeRollNumber,
  validatePassword,
} from '@/utils/validators';

export { REGISTRATION_NETWORK_ERROR };

export function buildAuthRedirectUrl(routePath = '/login') {
  return buildRedirectUrl(routePath, {
    origin: typeof window !== 'undefined' ? window.location.origin : '',
    basePath: import.meta.env.BASE_URL || '/',
  });
}

function verifyHumanPayload(honeypot, captchaToken) {
  assertHumanSubmission({
    honeypot,
    captchaToken,
    turnstileSiteKey: import.meta.env.VITE_TURNSTILE_SITE_KEY || '',
  });
}

/**
 * Invokes /api/auth first (Node/Vercel backend), seamlessly falling back to
 * PostgreSQL RPC directly when served as a pure static build without /api routes.
 */
async function callAuthEndpointOrRpc(action, apiPayload, rpcName, rpcParams, { includeSession = false } = {}) {
  const apiRes = await tryInvokeApiRoute(
    'auth',
    { action, ...apiPayload },
    { timeoutMs: 20000, includeSession },
  );
  if (apiRes.handled) {
    return apiRes.data;
  }

  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc(rpcName, rpcParams);
  if (error) {
    throw error;
  }
  return data;
}

function persistVerifiedAuthResult(result) {
  const token = String(result?.session_token || result?.sessionToken || '').trim();
  const user = result?.user || null;
  const account = result?.account || null;

  if (!token || !user?.id) {
    throw new Error('Authentication succeeded without an active session payload.');
  }

  setManualSession({
    sessionToken: token,
    expiresAt: result?.expires_at || result?.expiresAt || null,
    user,
    account,
  });

  const studentObj = account?.student ?? null;

  return {
    user,
    session: {
      access_token: token,
      expires_at: result?.expires_at || result?.expiresAt || null,
      user,
    },
    sessionToken: token,
    expiresAt: result?.expires_at || result?.expiresAt || null,
    role: account?.role ?? null,
    isActive: account?.isActive !== false,
    deactivationReason: account?.deactivationReason || '',
    studentProfile: studentObj,
    studentSummary: studentObj
      ? {
          rollNumber: studentObj.roll_number,
          fullName: studentObj.full_name,
          email: studentObj.email,
          status: studentObj.status,
        }
      : null,
    staffProfile: account?.staffProfile ?? null,
    requiresEmailConfirmation: false,
    needsEmailConfirmation: false,
  };
}

/**
 * Checks whether a roll number and email are currently unused in PostgreSQL.
 */
export async function checkRegistrationAvailability({ rollNumber, email }) {
  const cleanRoll = normalizeRollNumber(rollNumber);
  const cleanEmail = normalizeEmail(email);

  try {
    const data = await callAuthEndpointOrRpc(
      'check_student_availability',
      { rollNumber: cleanRoll, email: cleanEmail },
      'check_registration_availability',
      { p_roll_number: cleanRoll, p_email: cleanEmail },
    );

    return {
      rollAvailable: Boolean(data?.roll_available ?? data?.roll_number_available),
      emailAvailable: Boolean(data?.email_available),
    };
  } catch (error) {
    if (isNetworkFailure(error, error?.message || '')) {
      throw new Error(REGISTRATION_NETWORK_ERROR, { cause: error });
    }
    throw new Error(error?.message || 'Unable to verify registration availability.', { cause: error });
  }
}

/**
 * Checks whether a faculty/staff ID and email are currently unused in PostgreSQL.
 */
export async function checkStaffRegistrationAvailability({ staffCode, email }) {
  const cleanCode = normalizeRollNumber(staffCode);
  const cleanEmail = normalizeEmail(email);

  try {
    const data = await callAuthEndpointOrRpc(
      'check_staff_availability',
      { staffCode: cleanCode, email: cleanEmail },
      'check_staff_registration_availability',
      { p_staff_code: cleanCode, p_email: cleanEmail },
    );

    return {
      staffCodeAvailable: Boolean(data?.staff_code_available),
      emailAvailable: Boolean(data?.email_available),
    };
  } catch (error) {
    throw new Error(error?.message || 'Unable to verify faculty registration availability.', {
      cause: error,
    });
  }
}

/**
 * Registers a student directly in PostgreSQL (pgcrypto bcrypt + opaque SHA-256 session).
 * Zero Supabase GoTrue calls, zero confirmation emails, and zero email rate limits.
 */
export async function registerStudent({
  rollNumber,
  fullName,
  email,
  password,
  captchaToken = '',
  honeypot = '',
}) {
  verifyHumanPayload(honeypot, captchaToken);

  const cleanRoll = normalizeRollNumber(rollNumber);
  const cleanName = normalizeFullName(fullName);
  const cleanEmail = normalizeEmail(email);

  let data;
  try {
    data = await callAuthEndpointOrRpc(
      'register_student',
      {
        rollNumber: cleanRoll,
        fullName: cleanName,
        email: cleanEmail,
        password,
        captchaToken,
        honeypot,
      },
      'manual_register_student',
      {
        p_roll_number: cleanRoll,
        p_full_name: cleanName,
        p_email: cleanEmail,
        p_password: password,
      },
    );
  } catch (error) {
    throw buildFormattedAuthError(error, {
      fallbackMessage: error?.message || 'Registration failed. Please verify your details.',
      networkMessage: REGISTRATION_NETWORK_ERROR,
      checkRollNumber: true,
    });
  }

  return persistVerifiedAuthResult(data);
}

/**
 * Registers a teacher/administrator account in PostgreSQL with Pending Approval status
 * until reviewed and approved by the Super Admin.
 */
export async function registerStaffRequest({
  staffCode,
  fullName,
  email,
  department,
  requestedRole,
  password,
  captchaToken = '',
  honeypot = '',
}) {
  verifyHumanPayload(honeypot, captchaToken);

  const cleanCode = normalizeRollNumber(staffCode);
  const cleanName = normalizeFullName(fullName);
  const cleanEmail = normalizeEmail(email);
  const cleanDepartment = String(department || '').trim();
  const cleanRole = ['teacher', 'admin'].includes(requestedRole) ? requestedRole : 'teacher';

  if (cleanEmail === 'karthikhruth@gmail.com') {
    throw new Error(
      'This email belongs to the primary Super Admin. Please sign in directly via Administrator Login.',
    );
  }

  let data;
  try {
    data = await callAuthEndpointOrRpc(
      'register_staff',
      {
        staffCode: cleanCode,
        fullName: cleanName,
        email: cleanEmail,
        department: cleanDepartment,
        requestedRole: cleanRole,
        password,
        captchaToken,
        honeypot,
      },
      'manual_register_staff',
      {
        p_staff_code: cleanCode,
        p_full_name: cleanName,
        p_email: cleanEmail,
        p_department: cleanDepartment || null,
        p_requested_role: cleanRole,
        p_password: password,
      },
    );
  } catch (error) {
    const formatted = buildFormattedAuthError(error, {
      fallbackMessage: error?.message || 'Faculty/admin registration failed.',
      networkMessage: REGISTRATION_NETWORK_ERROR,
    });
    if (/staff_code/i.test(error?.message || '')) {
      formatted.fieldErrors = {
        ...(formatted.fieldErrors || {}),
        staffCode: 'This Faculty / Staff ID is already registered.',
      };
    }
    throw formatted;
  }

  return {
    userId: data?.user_id || null,
    staffSummary: data?.staffSummary || {
      staffCode: cleanCode,
      fullName: cleanName,
      email: cleanEmail,
      department: cleanDepartment,
      requestedRole: cleanRole,
      status: 'pending_approval',
    },
  };
}

async function signInPortal({ identifier, password, portal, missingMessage, fallbackMessage }) {
  const loginIdent = String(identifier || '').trim();
  if (!loginIdent || !password) {
    throw new Error(missingMessage);
  }

  let data;
  try {
    data = await callAuthEndpointOrRpc(
      'login',
      { identifier: loginIdent, password, portal },
      'manual_login_user',
      { p_identifier: loginIdent, p_password: password, p_portal: portal },
    );
  } catch (error) {
    if (isNetworkFailure(error, error?.message || '')) {
      throw new Error('Unable to sign in. Please check your connection and try again.', {
        cause: error,
      });
    }
    throw new Error(error?.message || fallbackMessage, { cause: error });
  }

  return persistVerifiedAuthResult(data);
}

/**
 * Signs in a registered student using Email Address OR College Roll Number + Password
 * via PostgreSQL bcrypt verification.
 */
export function signInWithEmail({ email, identifier, password }) {
  return signInPortal({
    identifier: identifier || email,
    password,
    portal: 'student',
    missingMessage: 'Please enter your Email or Roll Number and Password.',
    fallbackMessage: 'Sign in failed.',
  });
}

/**
 * Signs in an authorized administrator or teacher using Email or Staff ID + Password
 * via PostgreSQL bcrypt verification and role gating.
 */
export function signInStaffWithEmail({ email, identifier, password }) {
  return signInPortal({
    identifier: identifier || email,
    password,
    portal: 'staff',
    missingMessage: 'Please enter your Staff Email / ID and Password.',
    fallbackMessage: 'Administrative sign in failed.',
  });
}

/**
 * Validates the currently stored manual session token against PostgreSQL.
 */
export async function verifyStoredSession() {
  const stored = getManualSession();
  const token = stored?.sessionToken || getManualSessionToken();
  if (!token) {
    return { valid: false, reason: '' };
  }

  try {
    const data = await callAuthEndpointOrRpc(
      'session',
      { sessionToken: token },
      'manual_verify_session_token',
      { p_session_token: token },
      { includeSession: true },
    );

    if (!data?.valid || !data?.user?.id) {
      clearManualSession();
      return { valid: false, reason: data?.reason || 'Session expired or revoked.' };
    }

    setManualSession({
      sessionToken: token,
      expiresAt: data.expires_at || stored?.expiresAt || null,
      user: data.user,
      account: data.account,
    });

    return {
      valid: true,
      sessionToken: token,
      expiresAt: data.expires_at || stored?.expiresAt || null,
      user: data.user,
      account: data.account,
    };
  } catch (error) {
    if (isNetworkFailure(error, error?.message || '')) {
      return {
        valid: Boolean(stored?.user?.id),
        offlineDegraded: true,
        sessionToken: token,
        expiresAt: stored?.expiresAt || null,
        user: stored?.user || null,
        account: stored?.account || null,
      };
    }
    clearManualSession();
    return { valid: false, reason: error?.message || 'Session validation failed.' };
  }
}

/**
 * Fetches fresh role, active-state, student profile, and staff profile from PostgreSQL.
 */
export async function fetchAccountContext(userId) {
  const client = ensureSupabaseClient();
  if (!userId) {
    return {
      role: null,
      isActive: false,
      deactivationReason: '',
      studentProfile: null,
      staffProfile: null,
    };
  }

  const [roleWithLifecycleRes, studentRes, staffRes] = await Promise.all([
    client
      .from('user_roles')
      .select('role, is_active, deactivated_at, deactivation_reason')
      .eq('user_id', userId)
      .maybeSingle(),
    client
      .from('students')
      .select('id, user_id, roll_number, full_name, email, status, status_reason, verified_at, created_at')
      .eq('user_id', userId)
      .maybeSingle(),
    client
      .from('staff_profiles')
      .select(
        'id, user_id, staff_code, full_name, email, department, requested_role, assigned_role, status, status_reason, reviewed_at, created_at',
      )
      .eq('user_id', userId)
      .maybeSingle(),
  ]);

  if (roleWithLifecycleRes.error) {
    throw new Error(roleWithLifecycleRes.error.message || 'Failed to load user role.');
  }
  if (studentRes.error) {
    throw new Error(studentRes.error.message || 'Failed to load student profile.');
  }
  if (staffRes.error && staffRes.error.code !== 'PGRST116') {
    throw new Error(staffRes.error.message || 'Failed to load staff profile.');
  }

  const roleRow = roleWithLifecycleRes.data;
  const resolvedRole = roleRow?.role ?? (studentRes.data ? 'student' : null);
  const roleActiveFlag = roleRow?.is_active ?? true;
  const studentBlocked =
    studentRes.data && ['suspended', 'rejected'].includes(studentRes.data.status);
  const staffBlocked =
    staffRes.data && ['suspended', 'rejected'].includes(staffRes.data.status);
  const isActive =
    resolvedRole === 'super_admin' ||
    (roleActiveFlag !== false && !studentBlocked && !staffBlocked);

  return {
    role: resolvedRole,
    isActive,
    deactivationReason:
      roleRow?.deactivation_reason ||
      studentRes.data?.status_reason ||
      staffRes.data?.status_reason ||
      '',
    studentProfile: studentRes.data ?? null,
    staffProfile: staffRes.data ?? null,
  };
}

/**
 * Queries PostgreSQL security status to verify the active manual session has not been deactivated.
 */
export async function checkAccountSecurityState() {
  const token = getManualSessionToken();
  if (!token) {
    return { exists: false, is_active: false };
  }

  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('get_my_account_security_state');
  if (!error && data) {
    return data;
  }

  const verified = await verifyStoredSession();
  if (!verified.valid) {
    return { exists: false, is_active: false, reason: verified.reason || null };
  }
  return {
    exists: true,
    is_active: verified.account?.isActive !== false,
    role: verified.account?.role || null,
    reason: verified.account?.deactivationReason || null,
  };
}

/**
 * Updates the signed-in user's password directly in PostgreSQL (no email confirmation links).
 */
export async function changeAuthenticatedPassword({ currentPassword, newPassword }) {
  if (!currentPassword) {
    throw new Error('Please enter your current password.');
  }
  const passwordErr = validatePassword(newPassword);
  if (passwordErr) {
    throw new Error(passwordErr);
  }

  return callAuthEndpointOrRpc(
    'change_password',
    { currentPassword, newPassword },
    'manual_change_my_password',
    { p_current_password: currentPassword, p_new_password: newPassword },
    { includeSession: true },
  );
}

/**
 * Signs out the current manual session in PostgreSQL and clears local storage.
 */
export async function signOutCurrentUser({ allSessions = false, silent = false } = {}) {
  const token = getManualSessionToken();
  try {
    if (token) {
      await callAuthEndpointOrRpc(
        'logout',
        { sessionToken: token, allSessions },
        'manual_logout_session',
        { p_session_token: token, p_all_sessions: Boolean(allSessions) },
        { includeSession: true },
      );
    }
  } catch (err) {
    if (!silent) {
      clearManualSession();
      throw new Error(err?.message || 'Failed to revoke server session.', { cause: err });
    }
  }
  clearManualSession();
}
