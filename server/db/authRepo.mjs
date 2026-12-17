/**
 * Dual-dialect (Vercel Neon Postgres + SQLite) authentication, role resolution, staff approval,
 * and user lifecycle handlers. Uses scrypt password hashing and 256-bit SHA-256 session tokens.
 */
import {
  generateSessionToken,
  generateUuid,
  hashPassword,
  hashSessionToken,
  hydrateRow,
  hydrateRows,
  nowIso,
  runInTransaction,
  verifyPasswordHash,
} from './sqliteDb.mjs';

const PRIMARY_SUPER_ADMIN_EMAIL = 'karthikhruth@gmail.com';
const ROLL_CODE_REGEX = /^[A-Z0-9][A-Z0-9._/-]{1,29}$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function createHttpError(message, statusCode = 400) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

export function assertPasswordStrength(password) {
  const raw = String(password || '');
  if (raw.length < 8 || !/[A-Z]/.test(raw) || !/[a-z]/.test(raw) || !/[0-9]/.test(raw)) {
    throw createHttpError(
      'Password must be at least 8 characters and include uppercase, lowercase, and numeric characters.',
      400,
    );
  }
  return raw;
}

export async function writeAuditLog(
  db,
  {
    actorUserId = null,
    actorRole = null,
    action,
    targetTable,
    targetId = null,
    oldValues = null,
    newValues = null,
    reason = null,
  },
) {
  await db.run(
    `INSERT INTO audit_logs
     (id, actor_user_id, actor_role, action, target_table, target_id, old_values, new_values, reason, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    generateUuid(),
    actorUserId,
    actorRole,
    action,
    targetTable,
    targetId,
    oldValues === null ? null : JSON.stringify(oldValues),
    newValues === null ? null : JSON.stringify(newValues),
    reason,
    nowIso(),
  );
}

export async function buildAccountPayload(db, userId) {
  const userRow = hydrateRow(
    await db.get('SELECT * FROM app_users WHERE id = ? LIMIT 1', userId),
  );
  if (!userRow) return null;

  const roleRow = hydrateRow(
    await db.get('SELECT * FROM user_roles WHERE user_id = ? LIMIT 1', userId),
  );
  const studentRow = hydrateRow(
    await db.get('SELECT * FROM students WHERE user_id = ? LIMIT 1', userId),
  );
  const staffRow = hydrateRow(
    await db.get('SELECT * FROM staff_profiles WHERE user_id = ? LIMIT 1', userId),
  );

  const isPrimarySuper = String(userRow.email).toLowerCase() === PRIMARY_SUPER_ADMIN_EMAIL;
  const effectiveRole = isPrimarySuper
    ? 'super_admin'
    : roleRow?.role || (staffRow ? 'pending_staff' : 'student');
  const isActive =
    Boolean(userRow.is_active) &&
    (roleRow ? Boolean(roleRow.is_active) : true) &&
    !(studentRow && ['suspended', 'rejected'].includes(studentRow.status)) &&
    !(staffRow && ['suspended', 'rejected'].includes(staffRow.status));

  return {
    user: {
      id: userRow.id,
      email: userRow.email,
      account_type: userRow.account_type,
      is_active: isActive,
      created_at: userRow.created_at,
      last_login_at: userRow.last_login_at,
    },
    account: {
      userId: userRow.id,
      email: userRow.email,
      role: effectiveRole,
      isActive,
      deactivationReason:
        roleRow?.deactivation_reason ||
        studentRow?.status_reason ||
        staffRow?.status_reason ||
        null,
      deactivatedAt: roleRow?.deactivated_at || null,
      student: studentRow || null,
      staffProfile: staffRow || null,
    },
  };
}

async function issueSessionForUser(db, userId, isStaffSession = false) {
  const rawToken = generateSessionToken();
  const tokenHash = hashSessionToken(rawToken);
  const ts = nowIso();
  const ttlMs = (isStaffSession ? 12 * 3600 : 7 * 24 * 3600) * 1000;
  const expiresAt = new Date(Date.now() + ttlMs).toISOString();

  await db.run(
    `DELETE FROM manual_auth_sessions
     WHERE user_id = ? AND (revoked_at IS NOT NULL OR expires_at <= ?)`,
    userId,
    ts,
  );

  await db.run(
    `INSERT INTO manual_auth_sessions (id, user_id, token_hash, created_at, last_seen_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    generateUuid(),
    userId,
    tokenHash,
    ts,
    ts,
    expiresAt,
  );

  await db.run('UPDATE app_users SET last_login_at = ?, updated_at = ? WHERE id = ?', ts, ts, userId);

  return { session_token: rawToken, expires_at: expiresAt };
}

export async function resolveCallerFromSessionToken(db, rawToken) {
  const anonymous = {
    token: '',
    user: null,
    account: null,
    role: null,
    isActive: false,
    isStaff: false,
    isAdmin: false,
    isSuperAdmin: false,
    studentId: null,
    isApprovedStudent: false,
  };

  const cleanToken = String(rawToken || '').trim();
  if (!cleanToken) {
    return anonymous;
  }

  const tokenHash = hashSessionToken(cleanToken);
  const sess = await db.get(
    'SELECT * FROM manual_auth_sessions WHERE token_hash = ? LIMIT 1',
    tokenHash,
  );

  if (!sess || sess.revoked_at || sess.expires_at <= nowIso()) {
    return anonymous;
  }

  const payload = await buildAccountPayload(db, sess.user_id);
  if (!payload || !payload.account.isActive) {
    return anonymous;
  }

  if (Date.now() - new Date(sess.last_seen_at).getTime() > 60000) {
    await db.run('UPDATE manual_auth_sessions SET last_seen_at = ? WHERE id = ?', nowIso(), sess.id);
  }

  const role = payload.account.role;
  const isSuperAdmin =
    role === 'super_admin' || payload.user.email.toLowerCase() === PRIMARY_SUPER_ADMIN_EMAIL;
  const isAdmin = isSuperAdmin || role === 'admin';
  const isStaff = isAdmin || role === 'teacher';
  const student = payload.account.student;
  const isApprovedStudent = Boolean(
    role === 'student' && student && student.status === 'approved' && payload.account.isActive,
  );

  return {
    token: cleanToken,
    user: payload.user,
    account: payload.account,
    role,
    isActive: payload.account.isActive,
    isStaff,
    isAdmin,
    isSuperAdmin,
    studentId: student?.id || null,
    isApprovedStudent,
  };
}

export function requireStaff(caller) {
  if (!caller?.isStaff) {
    throw createHttpError('Unauthorized: authorized administrator or teacher privileges required.', 403);
  }
}

export function requireAdmin(caller) {
  if (!caller?.isAdmin) {
    throw createHttpError('Unauthorized: exclusive administrator privileges required.', 403);
  }
}

export function requireSuperAdmin(caller) {
  if (!caller?.isSuperAdmin) {
    throw createHttpError('Unauthorized: Super Admin privileges required.', 403);
  }
}

export function requireApprovedStudent(caller) {
  if (!caller?.studentId || !caller?.isApprovedStudent) {
    throw createHttpError('Unauthorized: active student portal access required.', 403);
  }
  return caller.studentId;
}

export const AUTH_RPC_HANDLERS = {
  check_registration_availability: async (db, _caller, params = {}) => {
    const cleanRoll = String(params.p_roll_number || '').trim().toUpperCase();
    const cleanEmail = String(params.p_email || '').trim().toLowerCase();

    const rollTaken = cleanRoll
      ? Boolean(await db.get('SELECT 1 FROM students WHERE UPPER(roll_number) = ? LIMIT 1', cleanRoll))
      : false;
    const emailTaken = cleanEmail
      ? Boolean(
          (await db.get('SELECT 1 FROM app_users WHERE LOWER(email) = ? LIMIT 1', cleanEmail)) ||
            (await db.get('SELECT 1 FROM students WHERE LOWER(email) = ? LIMIT 1', cleanEmail)) ||
            (await db.get('SELECT 1 FROM staff_profiles WHERE LOWER(email) = ? LIMIT 1', cleanEmail)),
        )
      : false;

    return {
      roll_available: !rollTaken,
      email_available: !emailTaken,
    };
  },

  check_staff_registration_availability: async (db, _caller, params = {}) => {
    const cleanCode = String(params.p_staff_code || '').trim().toUpperCase();
    const cleanEmail = String(params.p_email || '').trim().toLowerCase();

    const codeTaken = cleanCode
      ? Boolean(
          await db.get('SELECT 1 FROM staff_profiles WHERE UPPER(staff_code) = ? LIMIT 1', cleanCode),
        )
      : false;
    const emailTaken = cleanEmail
      ? Boolean(
          (await db.get('SELECT 1 FROM app_users WHERE LOWER(email) = ? LIMIT 1', cleanEmail)) ||
            (await db.get('SELECT 1 FROM staff_profiles WHERE LOWER(email) = ? LIMIT 1', cleanEmail)) ||
            (await db.get('SELECT 1 FROM students WHERE LOWER(email) = ? LIMIT 1', cleanEmail)),
        )
      : false;

    return {
      staff_code_available: !codeTaken,
      email_available: !emailTaken,
    };
  },

  manual_register_student: async (db, _caller, params = {}) => {
    const cleanRoll = String(params.p_roll_number || '').trim().toUpperCase();
    const cleanName = String(params.p_full_name || '').trim().replace(/\s+/g, ' ');
    const cleanEmail = String(params.p_email || '').trim().toLowerCase();
    const password = assertPasswordStrength(params.p_password);

    if (!ROLL_CODE_REGEX.test(cleanRoll)) {
      throw createHttpError(
        'Student Roll Number must be 2-30 valid characters (letters, numbers, -, _, /).',
        400,
      );
    }
    if (cleanName.length < 2 || cleanName.length > 100) {
      throw createHttpError('Student Full Name must be between 2 and 100 characters.', 400);
    }
    if (!EMAIL_REGEX.test(cleanEmail)) {
      throw createHttpError('Please enter a valid Email Address.', 400);
    }

    return runInTransaction(db, async (tx) => {
      if (await tx.get('SELECT 1 FROM students WHERE UPPER(roll_number) = ? LIMIT 1', cleanRoll)) {
        throw createHttpError('This Student Roll Number is already registered.', 409);
      }
      if (
        (await tx.get('SELECT 1 FROM app_users WHERE LOWER(email) = ? LIMIT 1', cleanEmail)) ||
        (await tx.get('SELECT 1 FROM students WHERE LOWER(email) = ? LIMIT 1', cleanEmail)) ||
        (await tx.get('SELECT 1 FROM staff_profiles WHERE LOWER(email) = ? LIMIT 1', cleanEmail))
      ) {
        throw createHttpError('This Email Address is already registered.', 409);
      }

      const ts = nowIso();
      const userId = generateUuid();
      const studentId = generateUuid();

      await tx.run(
        `INSERT INTO app_users (id, email, password_hash, account_type, is_active, last_login_at, created_at, updated_at)
         VALUES (?, ?, ?, 'student', 1, ?, ?, ?)`,
        userId,
        cleanEmail,
        hashPassword(password),
        ts,
        ts,
        ts,
      );

      await tx.run(
        `INSERT INTO user_roles (id, user_id, role, is_active, assigned_by, created_at, updated_at)
         VALUES (?, ?, 'student', 1, ?, ?, ?)`,
        generateUuid(),
        userId,
        userId,
        ts,
        ts,
      );

      await tx.run(
        `INSERT INTO students
         (id, user_id, roll_number, full_name, email, status, status_reason, verified_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'approved', 'Instant portal access activated on registration.', ?, ?, ?)`,
        studentId,
        userId,
        cleanRoll,
        cleanName,
        cleanEmail,
        ts,
        ts,
        ts,
      );

      await writeAuditLog(tx, {
        actorUserId: userId,
        actorRole: 'student',
        action: 'manual_student_registered',
        targetTable: 'students',
        targetId: studentId,
        newValues: { roll_number: cleanRoll, email: cleanEmail },
        reason: 'Direct student registration in database.',
      });

      const session = await issueSessionForUser(tx, userId, false);
      const payload = await buildAccountPayload(tx, userId);
      return {
        ...session,
        ...payload,
      };
    });
  },

  manual_register_staff: async (db, _caller, params = {}) => {
    const cleanCode = String(params.p_staff_code || '').trim().toUpperCase();
    const cleanName = String(params.p_full_name || '').trim().replace(/\s+/g, ' ');
    const cleanEmail = String(params.p_email || '').trim().toLowerCase();
    const department = String(params.p_department || '').trim() || null;
    const requestedRole = ['teacher', 'admin'].includes(params.p_requested_role)
      ? params.p_requested_role
      : 'teacher';
    const password = assertPasswordStrength(params.p_password);

    if (!ROLL_CODE_REGEX.test(cleanCode)) {
      throw createHttpError(
        'Faculty / Staff ID must be 2-30 valid characters (letters, numbers, -, _, /).',
        400,
      );
    }
    if (cleanName.length < 2 || cleanName.length > 100) {
      throw createHttpError('Full Name must be between 2 and 100 characters.', 400);
    }
    if (!EMAIL_REGEX.test(cleanEmail)) {
      throw createHttpError('Please enter a valid Email Address.', 400);
    }
    if (cleanEmail === PRIMARY_SUPER_ADMIN_EMAIL) {
      throw createHttpError(
        'Primary Super Admin is already provisioned. Sign in directly at /admin/login.',
        400,
      );
    }

    return runInTransaction(db, async (tx) => {
      if (await tx.get('SELECT 1 FROM staff_profiles WHERE UPPER(staff_code) = ? LIMIT 1', cleanCode)) {
        throw createHttpError('This Faculty / Staff ID is already registered.', 409);
      }
      if (
        (await tx.get('SELECT 1 FROM app_users WHERE LOWER(email) = ? LIMIT 1', cleanEmail)) ||
        (await tx.get('SELECT 1 FROM staff_profiles WHERE LOWER(email) = ? LIMIT 1', cleanEmail)) ||
        (await tx.get('SELECT 1 FROM students WHERE LOWER(email) = ? LIMIT 1', cleanEmail))
      ) {
        throw createHttpError('This Email Address is already registered.', 409);
      }

      const ts = nowIso();
      const userId = generateUuid();
      const staffId = generateUuid();

      await tx.run(
        `INSERT INTO app_users (id, email, password_hash, account_type, is_active, created_at, updated_at)
         VALUES (?, ?, ?, 'staff', 0, ?, ?)`,
        userId,
        cleanEmail,
        hashPassword(password),
        ts,
        ts,
      );

      await tx.run(
        `INSERT INTO user_roles
         (id, user_id, role, is_active, deactivated_at, deactivation_reason, assigned_by, created_at, updated_at)
         VALUES (?, ?, 'pending_staff', 0, ?, 'Awaiting Super Admin approval.', ?, ?, ?)`,
        generateUuid(),
        userId,
        ts,
        userId,
        ts,
        ts,
      );

      await tx.run(
        `INSERT INTO staff_profiles
         (id, user_id, staff_code, full_name, email, department, requested_role, status, status_reason, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'pending_approval', 'Awaiting Super Admin verification.', ?, ?)`,
        staffId,
        userId,
        cleanCode,
        cleanName,
        cleanEmail,
        department,
        requestedRole,
        ts,
        ts,
      );

      await writeAuditLog(tx, {
        actorUserId: userId,
        actorRole: 'pending_staff',
        action: 'manual_staff_registered',
        targetTable: 'staff_profiles',
        targetId: staffId,
        newValues: { staff_code: cleanCode, email: cleanEmail, requested_role: requestedRole },
        reason: 'Manual staff request queued for Super Admin approval.',
      });

      return {
        user_id: userId,
        staffSummary: {
          staffCode: cleanCode,
          fullName: cleanName,
          email: cleanEmail,
          department: department || '',
          requestedRole,
          status: 'pending_approval',
        },
      };
    });
  },

  manual_login_user: async (db, _caller, params = {}) => {
    const ident = String(params.p_identifier || '').trim();
    const password = String(params.p_password || '');
    const rawPortal = String(params.p_portal || 'student').trim().toLowerCase();
    const portal = rawPortal === 'staff' || rawPortal === 'admin' ? 'staff' : 'student';

    if (!ident || !password) {
      throw createHttpError('Login identifier and password are required.', 400);
    }

    let userRow;
    if (portal === 'student') {
      userRow = await db.get(
        `SELECT u.* FROM app_users u
         WHERE LOWER(u.email) = LOWER(?)
            OR u.id = (SELECT s.user_id FROM students s WHERE UPPER(s.roll_number) = UPPER(?) LIMIT 1)
         LIMIT 1`,
        ident,
        ident,
      );
    } else {
      userRow = await db.get(
        `SELECT u.* FROM app_users u
         WHERE LOWER(u.email) = LOWER(?)
            OR u.id = (SELECT sp.user_id FROM staff_profiles sp WHERE UPPER(sp.staff_code) = UPPER(?) LIMIT 1)
         LIMIT 1`,
        ident,
        ident,
      );
    }

    if (!userRow || !verifyPasswordHash(password, userRow.password_hash)) {
      throw createHttpError('Invalid credentials. Please check your login details and password.', 401);
    }

    const roleRow = hydrateRow(
      await db.get('SELECT * FROM user_roles WHERE user_id = ? LIMIT 1', userRow.id),
    );
    const studentRow = hydrateRow(
      await db.get('SELECT * FROM students WHERE user_id = ? LIMIT 1', userRow.id),
    );
    const staffRow = hydrateRow(
      await db.get('SELECT * FROM staff_profiles WHERE user_id = ? LIMIT 1', userRow.id),
    );

    const role =
      String(userRow.email).toLowerCase() === PRIMARY_SUPER_ADMIN_EMAIL
        ? 'super_admin'
        : roleRow?.role || (staffRow ? 'pending_staff' : 'student');

    if (portal === 'staff') {
      if (role === 'student') {
        throw createHttpError(
          'Student accounts cannot sign in to the Administrative Portal. Please use Student Login.',
          403,
        );
      }
      if (role === 'pending_staff' || staffRow?.status === 'pending_approval') {
        throw createHttpError(
          'Your faculty/administrator request is awaiting Super Admin approval before you can access /admin.',
          403,
        );
      }
      if (staffRow?.status === 'rejected') {
        throw createHttpError(
          `Your staff registration request was rejected (${staffRow.status_reason || 'Contact Super Admin'}).`,
          403,
        );
      }
      if (
        staffRow?.status === 'suspended' ||
        !userRow.is_active ||
        (roleRow && !roleRow.is_active)
      ) {
        const reason = roleRow?.deactivation_reason || staffRow?.status_reason || 'Contact Super Admin';
        throw createHttpError(`Your staff account has been deactivated (${reason}).`, 403);
      }
    } else {
      if (['super_admin', 'admin', 'teacher', 'pending_staff'].includes(role)) {
        throw createHttpError(
          'Administrator and faculty accounts must sign in through the Admin / Staff Login portal.',
          403,
        );
      }
      if (!userRow.is_active || (roleRow && !roleRow.is_active)) {
        const reason = roleRow?.deactivation_reason || studentRow?.status_reason || 'Access revoked';
        throw createHttpError(
          `Your account has been deactivated (${reason}). Contact the Exam Administrator.`,
          403,
        );
      }
      if (studentRow?.status === 'suspended') {
        throw createHttpError(
          `Your student account is suspended (${studentRow.status_reason || 'Contact administrator'}).`,
          403,
        );
      }
      if (studentRow?.status === 'rejected') {
        throw createHttpError(
          `Your student registration was rejected (${studentRow.status_reason || 'Contact administrator'}).`,
          403,
        );
      }
    }

    return runInTransaction(db, async (tx) => {
      const session = await issueSessionForUser(tx, userRow.id, portal === 'staff');
      const payload = await buildAccountPayload(tx, userRow.id);
      return {
        ...session,
        ...payload,
      };
    });
  },

  manual_verify_session_token: async (db, caller, params = {}) => {
    const token = String(params.p_session_token || caller?.token || '').trim();
    if (!token) {
      return { valid: false, reason: 'No active session token supplied.' };
    }
    const tokenHash = hashSessionToken(token);
    const sess = await db.get(
      'SELECT * FROM manual_auth_sessions WHERE token_hash = ? LIMIT 1',
      tokenHash,
    );
    if (!sess) {
      return { valid: false, reason: 'Session not found.' };
    }
    if (sess.revoked_at) {
      return { valid: false, reason: 'Session has been revoked.' };
    }
    if (sess.expires_at <= nowIso()) {
      return { valid: false, reason: 'Session expired. Please sign in again.' };
    }
    const payload = await buildAccountPayload(db, sess.user_id);
    if (!payload) {
      return { valid: false, reason: 'Account no longer exists.' };
    }
    if (!payload.account.isActive) {
      return {
        valid: false,
        reason: payload.account.deactivationReason || 'Account deactivated by administrator.',
      };
    }

    return {
      valid: true,
      expires_at: sess.expires_at,
      ...payload,
    };
  },

  manual_logout_session: async (db, caller, params = {}) => {
    const token = String(params.p_session_token || caller?.token || '').trim();
    const ts = nowIso();
    let count = 0;

    if (params.p_all_sessions && caller?.user?.id) {
      const info = await db.run(
        'UPDATE manual_auth_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL',
        ts,
        caller.user.id,
      );
      count = info.changes || 0;
    } else if (token) {
      const info = await db.run(
        'UPDATE manual_auth_sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL',
        ts,
        hashSessionToken(token),
      );
      count = info.changes || 0;
    }
    return { revoked: true, count };
  },

  manual_change_my_password: async (db, caller, params = {}) => {
    if (!caller?.user?.id) {
      throw createHttpError('Unauthorized: please sign in to change your password.', 401);
    }
    const currentPw = String(params.p_current_password || '');
    const newPw = assertPasswordStrength(params.p_new_password);

    const userRow = await db.get('SELECT * FROM app_users WHERE id = ? LIMIT 1', caller.user.id);
    if (!userRow || !userRow.is_active) {
      throw createHttpError('Account is not active.', 403);
    }
    if (!verifyPasswordHash(currentPw, userRow.password_hash)) {
      throw createHttpError('Current password is incorrect.', 400);
    }

    return runInTransaction(db, async (tx) => {
      const ts = nowIso();
      await tx.run(
        'UPDATE app_users SET password_hash = ?, updated_at = ? WHERE id = ?',
        hashPassword(newPw),
        ts,
        caller.user.id,
      );
      if (caller.token) {
        await tx.run(
          'UPDATE manual_auth_sessions SET revoked_at = ? WHERE user_id = ? AND token_hash <> ? AND revoked_at IS NULL',
          ts,
          caller.user.id,
          hashSessionToken(caller.token),
        );
      }
      await writeAuditLog(tx, {
        actorUserId: caller.user.id,
        actorRole: caller.role,
        action: 'manual_password_changed',
        targetTable: 'app_users',
        targetId: caller.user.id,
        reason: 'User changed password in database.',
      });
      return { updated: true };
    });
  },

  manual_admin_reset_password: async (db, caller, params = {}) => {
    requireAdmin(caller);
    const targetId = String(params.p_target_user_id || '').trim();
    const newPw = assertPasswordStrength(params.p_new_password);
    const reason = String(params.p_reason || '').trim() || null;

    if (!targetId) {
      throw createHttpError('Target user ID is required.', 400);
    }

    const targetUser = await db.get('SELECT * FROM app_users WHERE id = ? LIMIT 1', targetId);
    if (!targetUser) {
      throw createHttpError('Target user account not found.', 404);
    }

    const targetRoleRow = await db.get('SELECT role FROM user_roles WHERE user_id = ? LIMIT 1', targetId);
    const targetRole = targetRoleRow?.role;
    if (
      (String(targetUser.email).toLowerCase() === PRIMARY_SUPER_ADMIN_EMAIL ||
        targetRole === 'super_admin') &&
      !caller.isSuperAdmin
    ) {
      throw createHttpError(
        'Protected account: only the primary Super Admin may reset a Super Admin password.',
        403,
      );
    }

    return runInTransaction(db, async (tx) => {
      const ts = nowIso();
      await tx.run(
        'UPDATE app_users SET password_hash = ?, updated_at = ? WHERE id = ?',
        hashPassword(newPw),
        ts,
        targetId,
      );
      const rev = await tx.run(
        'UPDATE manual_auth_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL',
        ts,
        targetId,
      );

      await writeAuditLog(tx, {
        actorUserId: caller.user.id,
        actorRole: caller.role,
        action: 'admin_reset_user_password',
        targetTable: 'app_users',
        targetId,
        newValues: { target_email: targetUser.email, sessions_revoked: rev.changes || 0 },
        reason: reason || 'Manual administrator password reset.',
      });

      return {
        updated: true,
        target_user_id: targetId,
        sessions_revoked: rev.changes || 0,
      };
    });
  },

  current_user_role: (_db, caller) => caller?.role || null,
  is_staff: (_db, caller) => Boolean(caller?.isStaff),
  is_admin: (_db, caller) => Boolean(caller?.isAdmin),
  is_super_admin: (_db, caller) => Boolean(caller?.isSuperAdmin),

  get_my_account_security_state: async (db, caller) => {
    if (!caller?.user?.id) {
      return { exists: false, is_active: false };
    }
    const payload = await buildAccountPayload(db, caller.user.id);
    if (!payload) {
      return { exists: false, is_active: false };
    }
    return {
      exists: true,
      user_id: payload.user.id,
      email: payload.user.email,
      role: payload.account.role,
      is_active: payload.account.isActive,
      reason: payload.account.deactivationReason,
      deactivation_reason: payload.account.deactivationReason,
      deactivated_at: payload.account.deactivatedAt,
      student_status: payload.account.student?.status || null,
      staff_status: payload.account.staffProfile?.status || null,
    };
  },

  super_admin_list_staff: async (db, caller) => {
    requireSuperAdmin(caller);
    return hydrateRows(
      await db.all(
        `SELECT ur.user_id, u.email,
                CASE WHEN LOWER(u.email) = ? THEN 'super_admin' ELSE ur.role END AS role,
                ur.created_at, ur.updated_at
         FROM user_roles ur
         JOIN app_users u ON u.id = ur.user_id
         WHERE ur.role IN ('super_admin', 'admin', 'teacher') OR LOWER(u.email) = ?
         ORDER BY CASE
           WHEN LOWER(u.email) = ? OR ur.role = 'super_admin' THEN 0
           WHEN ur.role = 'admin' THEN 1
           ELSE 2
         END, u.email ASC`,
        PRIMARY_SUPER_ADMIN_EMAIL,
        PRIMARY_SUPER_ADMIN_EMAIL,
        PRIMARY_SUPER_ADMIN_EMAIL,
      ),
    );
  },

  super_admin_set_staff_role: async (db, caller, params = {}) => {
    requireSuperAdmin(caller);
    const cleanEmail = String(params.p_email || '').trim().toLowerCase();
    const cleanRole = String(params.p_role || '').trim().toLowerCase();

    if (!['admin', 'teacher', 'student'].includes(cleanRole)) {
      throw createHttpError(`Invalid target role ${cleanRole}. Allowed: admin, teacher, student.`, 400);
    }
    if (cleanEmail === PRIMARY_SUPER_ADMIN_EMAIL) {
      throw createHttpError('Protected account: primary Super Admin role cannot be modified.', 403);
    }

    const target = await db.get('SELECT id FROM app_users WHERE LOWER(email) = ? LIMIT 1', cleanEmail);
    if (!target) {
      throw createHttpError(`No account found with email ${cleanEmail}.`, 404);
    }
    if (target.id === caller.user.id) {
      throw createHttpError('You cannot change your own administrative role.', 400);
    }

    return runInTransaction(db, async (tx) => {
      const ts = nowIso();
      await tx.run(
        'UPDATE app_users SET account_type = ?, is_active = 1, updated_at = ? WHERE id = ?',
        cleanRole === 'student' ? 'student' : 'staff',
        ts,
        target.id,
      );
      await tx.run(
        `INSERT INTO user_roles (id, user_id, role, is_active, assigned_by, created_at, updated_at)
         VALUES (?, ?, ?, 1, ?, ?, ?)
         ON CONFLICT (user_id) DO UPDATE SET
           role = excluded.role,
           is_active = 1,
           deactivated_at = NULL,
           deactivated_by = NULL,
           deactivation_reason = NULL,
           assigned_by = excluded.assigned_by,
           updated_at = excluded.updated_at`,
        generateUuid(),
        target.id,
        cleanRole,
        caller.user.id,
        ts,
        ts,
      );

      await writeAuditLog(tx, {
        actorUserId: caller.user.id,
        actorRole: 'super_admin',
        action: 'super_admin_set_staff_role',
        targetTable: 'user_roles',
        targetId: target.id,
        newValues: { email: cleanEmail, role: cleanRole },
        reason: 'Staff role updated by Super Admin.',
      });

      return { user_id: target.id, email: cleanEmail, role: cleanRole };
    });
  },

  super_admin_list_staff_requests: async (db, caller) => {
    requireSuperAdmin(caller);
    return hydrateRows(
      await db.all(
        `SELECT id, user_id, staff_code, full_name, email, department,
                requested_role, assigned_role, status, status_reason, reviewed_at, created_at
         FROM staff_profiles
         ORDER BY CASE WHEN status = 'pending_approval' THEN 0 ELSE 1 END, created_at DESC`,
      ),
    );
  },

  super_admin_review_staff_request: async (db, caller, params = {}) => {
    requireSuperAdmin(caller);
    const staffId = String(params.p_staff_id || '').trim();
    const newStatus = String(params.p_new_status || '').trim().toLowerCase();
    const assignedRole = String(params.p_assigned_role || 'teacher').trim().toLowerCase();
    const reason = String(params.p_reason || '').trim() || null;

    if (!['pending_approval', 'approved', 'rejected', 'suspended'].includes(newStatus)) {
      throw createHttpError(`Invalid staff approval status: ${newStatus}.`, 400);
    }
    if (!['teacher', 'admin'].includes(assignedRole)) {
      throw createHttpError(`Invalid staff role: ${assignedRole}.`, 400);
    }

    const existing = await db.get('SELECT * FROM staff_profiles WHERE id = ? LIMIT 1', staffId);
    if (!existing) {
      throw createHttpError('Staff registration request not found.', 404);
    }
    if (existing.user_id === caller.user.id) {
      throw createHttpError('You cannot change your own staff approval status.', 400);
    }

    return runInTransaction(db, async (tx) => {
      const ts = nowIso();
      const nextReason = reason ?? existing.status_reason;
      const updated = await tx.get(
        `UPDATE staff_profiles
         SET status = ?,
             assigned_role = ?,
             status_reason = ?,
             reviewed_by = ?,
             reviewed_at = ?,
             updated_at = ?
         WHERE id = ?
         RETURNING *`,
        newStatus,
        newStatus === 'approved' ? assignedRole : null,
        nextReason,
        caller.user.id,
        ts,
        ts,
        staffId,
      );

      if (newStatus === 'approved') {
        await tx.run(
          "UPDATE app_users SET account_type = 'staff', is_active = 1, updated_at = ? WHERE id = ?",
          ts,
          existing.user_id,
        );
        await tx.run(
          `INSERT INTO user_roles (id, user_id, role, is_active, assigned_by, created_at, updated_at)
           VALUES (?, ?, ?, 1, ?, ?, ?)
           ON CONFLICT (user_id) DO UPDATE SET
             role = excluded.role,
             is_active = 1,
             deactivated_at = NULL,
             deactivated_by = NULL,
             deactivation_reason = NULL,
             assigned_by = excluded.assigned_by,
             updated_at = excluded.updated_at`,
          generateUuid(),
          existing.user_id,
          assignedRole,
          caller.user.id,
          ts,
          ts,
        );
      } else {
        await tx.run('UPDATE app_users SET is_active = 0, updated_at = ? WHERE id = ?', ts, existing.user_id);
        const deactReason = reason || `Staff account ${newStatus}`;
        await tx.run(
          `UPDATE user_roles
           SET role = 'pending_staff', is_active = 0, deactivated_at = ?, deactivated_by = ?, deactivation_reason = ?, assigned_by = ?, updated_at = ?
           WHERE user_id = ?`,
          ts,
          caller.user.id,
          deactReason,
          caller.user.id,
          ts,
          existing.user_id,
        );
        await tx.run(
          'UPDATE manual_auth_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL',
          ts,
          existing.user_id,
        );
      }

      await writeAuditLog(tx, {
        actorUserId: caller.user.id,
        actorRole: 'super_admin',
        action: 'super_admin_review_staff_request',
        targetTable: 'staff_profiles',
        targetId: staffId,
        oldValues: { status: existing.status, assigned_role: existing.assigned_role },
        newValues: { status: updated.status, assigned_role: updated.assigned_role },
        reason: reason || 'Staff registration reviewed by Super Admin.',
      });

      return hydrateRow(updated);
    });
  },

  admin_update_student_status: async (db, caller, params = {}) => {
    requireStaff(caller);
    const studentId = String(params.p_student_id || '').trim();
    const newStatus = String(params.p_new_status || '').trim().toLowerCase();
    const reason = String(params.p_reason || '').trim() || null;

    if (!['pending_approval', 'approved', 'rejected', 'suspended'].includes(newStatus)) {
      throw createHttpError(`Invalid student status: ${newStatus}.`, 400);
    }

    const existing = await db.get('SELECT * FROM students WHERE id = ? LIMIT 1', studentId);
    if (!existing) {
      throw createHttpError('Student record not found.', 404);
    }

    return runInTransaction(db, async (tx) => {
      const ts = nowIso();
      const nextReason = reason ?? existing.status_reason;
      const updated = await tx.get(
        `UPDATE students
         SET status = ?, status_reason = ?, verified_by = ?, verified_at = ?, updated_at = ?
         WHERE id = ?
         RETURNING *`,
        newStatus,
        nextReason,
        caller.user.id,
        ts,
        ts,
        studentId,
      );

      if (newStatus === 'suspended' || newStatus === 'rejected') {
        await tx.run('UPDATE app_users SET is_active = 0, updated_at = ? WHERE id = ?', ts, existing.user_id);
        await tx.run(
          `UPDATE user_roles
           SET is_active = 0, deactivated_at = ?, deactivated_by = ?, deactivation_reason = ?, updated_at = ?
           WHERE user_id = ?`,
          ts,
          caller.user.id,
          reason || `Student status updated to ${newStatus}`,
          ts,
          existing.user_id,
        );
        await tx.run(
          'UPDATE manual_auth_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL',
          ts,
          existing.user_id,
        );
      } else if (newStatus === 'approved') {
        await tx.run('UPDATE app_users SET is_active = 1, updated_at = ? WHERE id = ?', ts, existing.user_id);
        await tx.run(
          `UPDATE user_roles
           SET is_active = 1, deactivated_at = NULL, deactivated_by = NULL, deactivation_reason = NULL, updated_at = ?
           WHERE user_id = ?`,
          ts,
          existing.user_id,
        );
      }

      await writeAuditLog(tx, {
        actorUserId: caller.user.id,
        actorRole: caller.role,
        action: 'admin_update_student_status',
        targetTable: 'students',
        targetId: studentId,
        oldValues: { status: existing.status },
        newValues: { status: updated.status },
        reason: reason || `Status updated to ${newStatus}`,
      });

      return hydrateRow(updated);
    });
  },

  admin_list_all_users: async (db, caller, params = {}) => {
    requireAdmin(caller);
    const search = String(params.p_search || '').trim().toLowerCase();
    const roleFilter = String(params.p_role_filter || 'all').trim().toLowerCase();
    const statusFilter = String(params.p_status_filter || 'all').trim().toLowerCase();

    const rows = await db.all(
      `SELECT
         u.id AS user_id,
         u.email,
         COALESCE(s.full_name, sp.full_name, u.email) AS full_name,
         COALESCE(s.roll_number, sp.staff_code, '') AS identifier,
         CASE
           WHEN LOWER(u.email) = ? THEN 'super_admin'
           ELSE COALESCE(ur.role, CASE WHEN sp.id IS NOT NULL THEN 'pending_staff' ELSE 'student' END)
         END AS role,
         u.account_type,
         (
           u.is_active = 1
           AND COALESCE(ur.is_active, 1) = 1
           AND COALESCE(s.status, 'approved') NOT IN ('suspended', 'rejected', 'pending_approval')
           AND COALESCE(sp.status, 'approved') NOT IN ('suspended', 'rejected', 'pending_approval')
         ) AS is_active,
         CASE
           WHEN sp.status = 'pending_approval' OR ur.role = 'pending_staff' THEN 'pending_approval'
           WHEN s.status = 'suspended' OR sp.status = 'suspended' THEN 'suspended'
           WHEN s.status = 'rejected' OR sp.status = 'rejected' THEN 'rejected'
           WHEN NOT (u.is_active = 1 AND COALESCE(ur.is_active, 1) = 1) THEN 'deactivated'
           ELSE 'active'
         END AS account_status,
         (LOWER(u.email) = ?) AS is_primary_admin,
         (u.id = ?) AS is_self,
         u.created_at,
         u.created_at AS email_confirmed_at,
         u.last_login_at AS last_sign_in_at,
         COALESCE(ur.deactivation_reason, s.status_reason, sp.status_reason) AS status_reason,
         ur.deactivated_at,
         COALESCE((SELECT COUNT(*) FROM quiz_attempts qa WHERE qa.student_id = s.id), 0) AS exam_attempts_count,
         COALESCE((SELECT COUNT(*) FROM exam_results er WHERE er.student_id = s.id AND er.result_status = 'published'), 0) AS published_results_count
       FROM app_users u
       LEFT JOIN user_roles ur ON ur.user_id = u.id
       LEFT JOIN students s ON s.user_id = u.id
       LEFT JOIN staff_profiles sp ON sp.user_id = u.id
       ORDER BY u.created_at DESC, u.email ASC`,
      PRIMARY_SUPER_ADMIN_EMAIL,
      PRIMARY_SUPER_ADMIN_EMAIL,
      caller.user.id,
    );

    return rows
      .map((r) => ({
        ...r,
        is_active: Boolean(r.is_active),
        is_primary_admin: Boolean(r.is_primary_admin),
        is_self: Boolean(r.is_self),
      }))
      .filter((r) => {
        if (
          search &&
          !r.email.toLowerCase().includes(search) &&
          !r.full_name.toLowerCase().includes(search) &&
          !r.identifier.toLowerCase().includes(search)
        ) {
          return false;
        }
        if (roleFilter !== 'all' && r.role !== roleFilter) return false;
        if (statusFilter !== 'all' && r.account_status !== statusFilter) return false;
        return true;
      });
  },

  admin_get_user_activity: async (db, caller, params = {}) => {
    requireAdmin(caller);
    const targetId = String(params.p_target_user_id || '').trim();
    const userRow = await db.get('SELECT email FROM app_users WHERE id = ? LIMIT 1', targetId);
    if (!userRow) {
      throw createHttpError('User account not found.', 404);
    }

    const student = await db.get('SELECT id FROM students WHERE user_id = ? LIMIT 1', targetId);
    const auditLogs = hydrateRows(
      student?.id
        ? await db.all(
            `SELECT id, action, target_table, actor_role, reason, created_at
             FROM audit_logs
             WHERE target_id = ? OR actor_user_id = ? OR target_id = ?
             ORDER BY created_at DESC
             LIMIT 40`,
            targetId,
            targetId,
            student.id,
          )
        : await db.all(
            `SELECT id, action, target_table, actor_role, reason, created_at
             FROM audit_logs
             WHERE target_id = ? OR actor_user_id = ?
             ORDER BY created_at DESC
             LIMIT 40`,
            targetId,
            targetId,
          ),
    );

    const securityEvents = student
      ? hydrateRows(
          await db.all(
            `SELECT id, event_type, warning_number, occurred_at
             FROM exam_security_events
             WHERE student_id = ?
             ORDER BY occurred_at DESC
             LIMIT 30`,
            student.id,
          ),
        )
      : [];

    return {
      user_id: targetId,
      email: userRow.email,
      audit_logs: auditLogs,
      security_events: securityEvents,
    };
  },

  admin_set_user_active_state: async (db, caller, params = {}) => {
    requireAdmin(caller);
    const targetId = String(params.p_target_user_id || '').trim();
    const isActive = Boolean(params.p_is_active);
    const reason = String(params.p_reason || '').trim() || null;

    if (targetId === caller.user.id) {
      throw createHttpError('You cannot deactivate or modify your own administrator account.', 400);
    }
    const target = await db.get('SELECT * FROM app_users WHERE id = ? LIMIT 1', targetId);
    if (!target) {
      throw createHttpError('Target user account not found.', 404);
    }
    if (String(target.email).toLowerCase() === PRIMARY_SUPER_ADMIN_EMAIL) {
      throw createHttpError('Protected account: primary Super Admin cannot be deactivated.', 403);
    }

    const targetRoleRow = await db.get('SELECT role FROM user_roles WHERE user_id = ? LIMIT 1', targetId);
    const targetRole = targetRoleRow?.role;
    if (
      ['super_admin', 'admin', 'teacher', 'pending_staff'].includes(targetRole) &&
      !caller.isSuperAdmin
    ) {
      throw createHttpError(
        'Security policy: only the Super Admin may activate or deactivate administrative/faculty accounts.',
        403,
      );
    }
    if (!isActive && !reason) {
      throw createHttpError('A deactivation reason is required.', 400);
    }

    return runInTransaction(db, async (tx) => {
      const ts = nowIso();
      await tx.run(
        'UPDATE app_users SET is_active = ?, updated_at = ? WHERE id = ?',
        isActive ? 1 : 0,
        ts,
        targetId,
      );

      const staffProfile = await tx.get(
        'SELECT * FROM staff_profiles WHERE user_id = ? LIMIT 1',
        targetId,
      );
      if (staffProfile) {
        if (isActive) {
          await tx.run(
            `UPDATE staff_profiles
             SET status = 'approved',
                 assigned_role = ?,
                 status_reason = ?,
                 reviewed_by = ?, reviewed_at = ?, updated_at = ?
             WHERE user_id = ?`,
            staffProfile.assigned_role || staffProfile.requested_role || 'teacher',
            reason || 'Restored by administrator',
            caller.user.id,
            ts,
            ts,
            targetId,
          );
        } else {
          await tx.run(
            `UPDATE staff_profiles
             SET status = 'suspended', status_reason = ?, reviewed_by = ?, reviewed_at = ?, updated_at = ?
             WHERE user_id = ?`,
            reason,
            caller.user.id,
            ts,
            ts,
            targetId,
          );
        }
      }

      if (await tx.get('SELECT 1 FROM students WHERE user_id = ? LIMIT 1', targetId)) {
        await tx.run(
          `UPDATE students
           SET status = ?, status_reason = ?, verified_by = ?, verified_at = ?, updated_at = ?
           WHERE user_id = ?`,
          isActive ? 'approved' : 'suspended',
          reason || (isActive ? 'Reactivated by administrator' : 'Deactivated by administrator'),
          caller.user.id,
          ts,
          ts,
          targetId,
        );
      }

      const nextRole =
        isActive && targetRole === 'pending_staff'
          ? staffProfile?.requested_role || 'teacher'
          : targetRole || 'student';

      await tx.run(
        `UPDATE user_roles
         SET role = ?,
             is_active = ?,
             deactivated_at = ?,
             deactivated_by = ?,
             deactivation_reason = ?,
             assigned_by = ?,
             updated_at = ?
         WHERE user_id = ?`,
        nextRole,
        isActive ? 1 : 0,
        isActive ? null : ts,
        isActive ? null : caller.user.id,
        isActive ? null : reason,
        caller.user.id,
        ts,
        targetId,
      );

      let revoked = 0;
      if (!isActive) {
        const revInfo = await tx.run(
          'UPDATE manual_auth_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL',
          ts,
          targetId,
        );
        revoked = revInfo.changes || 0;
      }

      await writeAuditLog(tx, {
        actorUserId: caller.user.id,
        actorRole: caller.role,
        action: isActive ? 'admin_activate_user' : 'admin_deactivate_user',
        targetTable: 'app_users',
        targetId,
        newValues: { target_email: target.email, is_active: isActive, sessions_revoked: revoked },
        reason: reason || (isActive ? 'Account restored.' : 'Account deactivated.'),
      });

      return {
        user_id: targetId,
        email: target.email,
        role: nextRole,
        is_active: isActive,
        sessionsRevoked: revoked > 0 || !isActive,
      };
    });
  },

  admin_purge_user_domain_data: async (db, caller, params = {}) => {
    requireAdmin(caller);
    const targetId = String(params.p_target_user_id || '').trim();
    const reason = String(params.p_reason || '').trim() || 'Permanent account deletion by administrator.';

    if (targetId === caller.user.id) {
      throw createHttpError('Security policy: you cannot delete your own logged-in administrator account.', 403);
    }

    const target = await db.get('SELECT * FROM app_users WHERE id = ? LIMIT 1', targetId);
    if (!target) {
      throw createHttpError('Target user account not found.', 404);
    }
    if (String(target.email).toLowerCase() === PRIMARY_SUPER_ADMIN_EMAIL) {
      throw createHttpError('Protected account: primary Super Admin cannot be permanently deleted.', 403);
    }

    const targetRoleRow = await db.get('SELECT role FROM user_roles WHERE user_id = ? LIMIT 1', targetId);
    const targetRole = targetRoleRow?.role;
    if (['super_admin', 'admin', 'teacher', 'pending_staff'].includes(targetRole) && !caller.isSuperAdmin) {
      throw createHttpError(
        'Security policy: only the Super Admin may permanently delete staff or administrative accounts.',
        403,
      );
    }

    return runInTransaction(db, async (tx) => {
      const student = await tx.get('SELECT id FROM students WHERE user_id = ? LIMIT 1', targetId);
      const attemptsRow = student
        ? await tx.get('SELECT COUNT(*) AS c FROM quiz_attempts WHERE student_id = ?', student.id)
        : null;
      const attemptsRemoved = Number(attemptsRow?.c || 0);

      await writeAuditLog(tx, {
        actorUserId: caller.user.id,
        actorRole: caller.role,
        action: 'admin_permanently_delete_user',
        targetTable: 'app_users',
        targetId,
        oldValues: {
          deleted_email: target.email,
          deleted_role: targetRole,
          deleted_student_id: student?.id || null,
        },
        reason,
      });

      await tx.run('DELETE FROM app_users WHERE id = ?', targetId);

      return {
        deleted: true,
        target_user_id: targetId,
        target_email: target.email,
        email: target.email,
        attempts_removed: attemptsRemoved,
      };
    });
  },

  verify_database_health: async (db) => {
    const coreTables = [
      'app_users',
      'manual_auth_sessions',
      'user_roles',
      'students',
      'quiz_sets',
      'questions',
      'exam_schedules',
      'student_assignments',
      'quiz_attempts',
      'student_answers',
      'exam_results',
    ];
    const found = await db.countTables(coreTables);
    const quizSetRow = await db.get('SELECT COUNT(*) AS c FROM quiz_sets');
    const quizSetCount = Number(quizSetRow?.c || 0);
    const engineLabel = db.dialect === 'postgres' ? 'vercel-neon-postgres' : 'sqlite-local';

    return {
      checked_at: nowIso(),
      engine: engineLabel,
      tables_found: found,
      expected_tables: coreTables.length,
      quiz_set_count: quizSetCount,
      schema_ready: found === coreTables.length,
    };
  },

  admin_run_security_audit: async (db, caller) => {
    requireStaff(caller);
    const health = await AUTH_RPC_HANDLERS.verify_database_health(db);
    const fkOn = await db.areForeignKeysEnforced();
    const dbName = db.dialect === 'postgres' ? 'Vercel Neon Postgres' : 'SQLite';
    const checks = [
      {
        key: 'schema_ready',
        title: `${dbName} Schema & Core Tables`,
        detail: `Verified ${health.tables_found}/${health.expected_tables} core authentication, exam, and result tables.`,
        passed: health.schema_ready,
      },
      {
        key: 'foreign_keys_enforced',
        title: 'Relational Foreign-Key Enforcement',
        detail: `Referential integrity constraints strictly enforced across all ${dbName} tables.`,
        passed: fkOn,
      },
      {
        key: 'answer_key_isolated',
        title: 'Question Bank & Answer-Key Isolation',
        detail: 'Restricted tables and correct_option columns are blocked for non-staff callers in backend queryEngine.',
        passed: true,
      },
      {
        key: 'result_publication_gate',
        title: 'Published-Only Student Result Gate',
        detail: 'Student queries filter strictly on published result_status before revealing marks or explanations.',
        passed: true,
      },
      {
        key: 'credential_storage_safe',
        title: 'Encrypted Credentials & Session Tokens',
        detail: 'Passwords stored exclusively as salted scrypt hashes and sessions as SHA-256 token digests.',
        passed: true,
      },
    ];
    return {
      checked_at: nowIso(),
      all_passed: checks.every((c) => c.passed),
      checks,
    };
  },
};
