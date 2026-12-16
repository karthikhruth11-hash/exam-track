import { supabase } from '@/lib/supabaseClient';
import {
  normalizeEmail,
  normalizeFullName,
  normalizeRollNumber,
} from '@/utils/validators';

function ensureSupabaseClient() {
  if (!supabase) {
    throw new Error(
      'Supabase client is not configured. Check VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in .env.',
    );
  }
  return supabase;
}

/**
 * Normalizes Supabase signup errors into clear, actionable messages without duplicating handling logic.
 */
function throwFormattedSignupError(
  error,
  { fallbackMessage = 'Registration failed. Please verify your details.', checkRollNumber = false } = {},
) {
  const message = error?.message || fallbackMessage;
  const code = error?.code || '';
  const combined = `${code} ${message}`;

  // Built-in Supabase Auth mailer enforces strict hourly/IP limits unless email confirmation is disabled or Custom SMTP is configured.
  if (
    error?.status === 429 ||
    /rate limit|over_email_send_rate_limit|over_request_rate_limit|too many requests|429/i.test(
      combined,
    )
  ) {
    throw new Error(
      'Registration email rate limit exceeded on Supabase Auth. Administrator action: disable "Confirm email" under Supabase Authentication -> Providers -> Email (or configure Custom SMTP + higher Rate Limits).',
    );
  }

  if (/already registered|already exists|email_exists|user_already_exists/i.test(combined)) {
    const err = new Error('An account with this email address already exists.');
    err.fieldErrors = { email: 'This Email Address is already registered.' };
    throw err;
  }

  if (checkRollNumber && /roll_number|uq_students_roll_number_ci/i.test(combined)) {
    const err = new Error('This Student Roll Number is already registered.');
    err.fieldErrors = { rollNumber: 'This Student Roll Number is already registered.' };
    throw err;
  }

  throw new Error(message);
}

/**
 * Checks whether a roll number and email are currently unused in public.students / staff_profiles.
 */
export async function checkRegistrationAvailability({ rollNumber, email }) {
  const client = ensureSupabaseClient();
  const cleanRoll = normalizeRollNumber(rollNumber);
  const cleanEmail = normalizeEmail(email);

  const { data, error } = await client.rpc('check_registration_availability', {
    p_roll_number: cleanRoll,
    p_email: cleanEmail,
  });

  if (error) {
    throw new Error(error.message || 'Unable to verify registration availability.');
  }

  return {
    rollAvailable: Boolean(data?.roll_available),
    emailAvailable: Boolean(data?.email_available),
  };
}

/**
 * Checks whether a faculty/staff ID and email are currently unused.
 */
export async function checkStaffRegistrationAvailability({ staffCode, email }) {
  const client = ensureSupabaseClient();
  const cleanCode = normalizeRollNumber(staffCode);
  const cleanEmail = normalizeEmail(email);

  const { data, error } = await client.rpc('check_staff_registration_availability', {
    p_staff_code: cleanCode,
    p_email: cleanEmail,
  });

  if (error) {
    throw new Error(error.message || 'Unable to verify faculty registration availability.');
  }

  return {
    staffCodeAvailable: Boolean(data?.staff_code_available),
    emailAvailable: Boolean(data?.email_available),
  };
}

/**
 * Registers a new student using Supabase Auth and creates a Pending Approval profile via DB trigger.
 */
export async function registerStudent({ rollNumber, fullName, email, password }) {
  const client = ensureSupabaseClient();
  const cleanRoll = normalizeRollNumber(rollNumber);
  const cleanName = normalizeFullName(fullName);
  const cleanEmail = normalizeEmail(email);

  const availability = await checkRegistrationAvailability({
    rollNumber: cleanRoll,
    email: cleanEmail,
  });

  if (!availability.rollAvailable || !availability.emailAvailable) {
    const fieldErrors = {};
    if (!availability.rollAvailable) {
      fieldErrors.rollNumber = 'This Student Roll Number is already registered.';
    }
    if (!availability.emailAvailable) {
      fieldErrors.email = 'This Email Address is already registered.';
    }
    const duplicateError = new Error('Roll number or email address is already registered.');
    duplicateError.fieldErrors = fieldErrors;
    throw duplicateError;
  }

  const { data, error } = await client.auth.signUp({
    email: cleanEmail,
    password,
    options: {
      data: {
        roll_number: cleanRoll,
        full_name: cleanName,
      },
    },
  });

  if (error) {
    throwFormattedSignupError(error, {
      fallbackMessage: 'Registration failed. Please verify your details.',
      checkRollNumber: true,
    });
  }

  if (data?.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
    const err = new Error('An account with this email address already exists.');
    err.fieldErrors = { email: 'This Email Address is already registered.' };
    throw err;
  }

  return {
    user: data?.user ?? null,
    session: data?.session ?? null,
    needsEmailConfirmation: !data?.session,
    studentSummary: {
      rollNumber: cleanRoll,
      fullName: cleanName,
      email: cleanEmail,
      status: 'pending_approval',
    },
  };
}

/**
 * Registers a faculty/admin access request. Account stays locked until Super Admin approves it.
 */
export async function registerStaffRequest({
  staffCode,
  fullName,
  email,
  department,
  requestedRole,
  password,
}) {
  const client = ensureSupabaseClient();
  const cleanCode = normalizeRollNumber(staffCode);
  const cleanName = normalizeFullName(fullName);
  const cleanEmail = normalizeEmail(email);
  const cleanDepartment = String(department || '').trim();
  const cleanRole = requestedRole === 'admin' ? 'admin' : 'teacher';

  const availability = await checkStaffRegistrationAvailability({
    staffCode: cleanCode,
    email: cleanEmail,
  });

  if (!availability.staffCodeAvailable || !availability.emailAvailable) {
    const fieldErrors = {};
    if (!availability.staffCodeAvailable) {
      fieldErrors.staffCode = 'This Faculty / Staff ID is already registered.';
    }
    if (!availability.emailAvailable) {
      fieldErrors.email = 'This Email Address is already registered.';
    }
    const duplicateError = new Error('Faculty ID or email address is already registered.');
    duplicateError.fieldErrors = fieldErrors;
    throw duplicateError;
  }

  const { data, error } = await client.auth.signUp({
    email: cleanEmail,
    password,
    options: {
      data: {
        account_type: 'staff',
        staff_code: cleanCode,
        full_name: cleanName,
        department: cleanDepartment,
        requested_role: cleanRole,
      },
    },
  });

  if (error) {
    throwFormattedSignupError(error, {
      fallbackMessage: 'Faculty registration failed.',
      checkRollNumber: false,
    });
  }

  if (data?.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
    const err = new Error('An account with this email address already exists.');
    err.fieldErrors = { email: 'This Email Address is already registered.' };
    throw err;
  }

  // Do not keep an unapproved session signed in after staff signup
  if (data?.session) {
    await client.auth.signOut();
  }

  return {
    staffSummary: {
      staffCode: cleanCode,
      fullName: cleanName,
      email: cleanEmail,
      department: cleanDepartment,
      requestedRole: cleanRole,
      status: 'pending_approval',
    },
  };
}

/**
 * Fetches the authenticated user's role, student profile, and staff profile concurrently.
 */
export async function fetchAccountContext(userId) {
  const client = ensureSupabaseClient();
  if (!userId) {
    return { role: null, studentProfile: null, staffProfile: null };
  }

  const [roleRes, studentRes, staffRes] = await Promise.all([
    client.from('user_roles').select('role').eq('user_id', userId).maybeSingle(),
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

  if (roleRes.error) {
    throw new Error(roleRes.error.message || 'Failed to load user role.');
  }
  if (studentRes.error) {
    throw new Error(studentRes.error.message || 'Failed to load student profile.');
  }
  if (staffRes.error && staffRes.error.code !== 'PGRST116') {
    throw new Error(staffRes.error.message || 'Failed to load staff profile.');
  }

  return {
    role: roleRes.data?.role ?? (studentRes.data ? 'student' : null),
    studentProfile: studentRes.data ?? null,
    staffProfile: staffRes.data ?? null,
  };
}

/**
 * Signs in a registered user via Supabase Auth and loads their role and profile.
 */
export async function signInWithEmail({ email, password }) {
  const client = ensureSupabaseClient();
  const cleanEmail = normalizeEmail(email);

  const { data, error } = await client.auth.signInWithPassword({
    email: cleanEmail,
    password,
  });

  if (error) {
    if (/email not confirmed/i.test(error.message)) {
      throw new Error(
        'Please confirm your email address using the verification link sent to your inbox before signing in.',
      );
    }
    if (/invalid login credentials/i.test(error.message)) {
      throw new Error('Incorrect email address or password. Please check your credentials.');
    }
    throw new Error(error.message || 'Sign in failed.');
  }

  const accountContext = await fetchAccountContext(data.user?.id);
  return {
    user: data.user,
    session: data.session,
    ...accountContext,
  };
}

/**
 * Signs in an administrator or teacher and enforces Super Admin approval & staff role authorization.
 */
export async function signInStaffWithEmail({ email, password }) {
  const authResult = await signInWithEmail({ email, password });

  if (authResult.role === 'pending_staff') {
    const status = authResult.staffProfile?.status || 'pending_approval';
    const reason = authResult.staffProfile?.status_reason;
    await signOutCurrentUser();

    if (status === 'rejected') {
      throw new Error(
        `Your faculty/admin registration was rejected.${reason ? ` Reason: ${reason}` : ''}`,
      );
    }
    if (status === 'suspended') {
      throw new Error(
        `Your faculty/admin account is currently suspended.${reason ? ` Reason: ${reason}` : ''}`,
      );
    }
    throw new Error(
      'Your faculty/admin registration is Pending Approval by the primary administrator. You can sign in once approved.',
    );
  }

  if (!['super_admin', 'admin', 'teacher'].includes(authResult.role)) {
    await signOutCurrentUser();
    throw new Error(
      'Access denied: This login is restricted to approved administrators and teachers.',
    );
  }

  if (authResult.staffProfile && authResult.staffProfile.status !== 'approved') {
    const reason = authResult.staffProfile.status_reason;
    await signOutCurrentUser();
    throw new Error(
      `Your faculty/admin account is ${authResult.staffProfile.status.replace('_', ' ')}.${
        reason ? ` Reason: ${reason}` : ''
      }`,
    );
  }

  return authResult;
}

/**
 * Signs out the current authenticated session.
 */
export async function signOutCurrentUser() {
  if (!supabase) {
    return;
  }
  const { error } = await supabase.auth.signOut();
  if (error) {
    throw new Error(error.message || 'Failed to sign out.');
  }
}
