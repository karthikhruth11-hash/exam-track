-- ============================================================================
-- Migration 018: Enterprise Admin Control, User Lifecycle & Session Security
-- Implements:
--   1. Active/Deactivated lifecycle tracking & server-side enforcement in RLS helpers
--   2. Exclusive Administrator User Management RPCs (activate, deactivate, restore, delete)
--   3. Self-protection & Primary Administrator protection against deactivation/deletion
--   4. Safe FK handling on result_publications (ON DELETE SET NULL + actor email snapshot)
--   5. Complete PUBLIC/anon REVOKE hardening across migrations 015, 016, and 018
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Account Lifecycle Tracking on public.user_roles
-- ----------------------------------------------------------------------------
ALTER TABLE public.user_roles
  ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS deactivated_at timestamptz,
  ADD COLUMN IF NOT EXISTS deactivated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS deactivation_reason text;

-- Ensure super_admin accounts are always active
UPDATE public.user_roles
SET is_active = true, deactivated_at = NULL, deactivated_by = NULL, deactivation_reason = NULL
WHERE role = 'super_admin' AND is_active = false;

-- Synchronize existing suspended/rejected students or suspended/rejected/pending staff
UPDATE public.user_roles ur
SET is_active = false
FROM public.students s
WHERE s.user_id = ur.user_id
  AND ur.role = 'student'
  AND s.status IN ('suspended', 'rejected')
  AND ur.is_active = true;

UPDATE public.user_roles ur
SET is_active = false
FROM public.staff_profiles sp
WHERE sp.user_id = ur.user_id
  AND ur.role <> 'super_admin'
  AND sp.status IN ('suspended', 'rejected', 'pending_approval')
  AND ur.is_active = true;

-- ----------------------------------------------------------------------------
-- 2. Fix Foreign Keys for Safe Permanent Deletion (Audit Retention Preserved)
-- ----------------------------------------------------------------------------
ALTER TABLE public.result_publications
  ADD COLUMN IF NOT EXISTS acted_by_email text;

ALTER TABLE public.result_publications
  ALTER COLUMN acted_by DROP NOT NULL;

ALTER TABLE public.result_publications
  DROP CONSTRAINT IF EXISTS result_publications_acted_by_fkey;

ALTER TABLE public.result_publications
  ADD CONSTRAINT result_publications_acted_by_fkey
  FOREIGN KEY (acted_by) REFERENCES auth.users(id) ON DELETE SET NULL;

-- Backfill actor email snapshot for existing result publication logs
UPDATE public.result_publications rp
SET acted_by_email = u.email
FROM auth.users u
WHERE rp.acted_by = u.id
  AND rp.acted_by_email IS NULL;

-- ----------------------------------------------------------------------------
-- 3. Harden Security Role Helpers (Enforce active status & staff approval)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_staff()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.user_roles ur
    LEFT JOIN public.staff_profiles sp ON sp.user_id = ur.user_id
    WHERE ur.user_id = auth.uid()
      AND ur.role IN ('super_admin', 'admin', 'teacher')
      AND ur.is_active = true
      AND (
        ur.role = 'super_admin'
        OR sp.id IS NULL
        OR sp.status = 'approved'
      )
  );
$$;

CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.user_roles ur
    LEFT JOIN public.staff_profiles sp ON sp.user_id = ur.user_id
    WHERE ur.user_id = auth.uid()
      AND ur.role IN ('super_admin', 'admin')
      AND ur.is_active = true
      AND (
        ur.role = 'super_admin'
        OR sp.id IS NULL
        OR sp.status = 'approved'
      )
  );
$$;

CREATE OR REPLACE FUNCTION public.is_super_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.user_roles ur
    WHERE ur.user_id = auth.uid()
      AND ur.role = 'super_admin'
      AND ur.is_active = true
  );
$$;

CREATE OR REPLACE FUNCTION public.is_approved_student()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.students s
    LEFT JOIN public.user_roles ur ON ur.user_id = s.user_id
    WHERE s.user_id = auth.uid()
      AND s.status = 'approved'
      AND COALESCE(ur.is_active, true) = true
  );
$$;

-- ----------------------------------------------------------------------------
-- 4. Current Authenticated Account Security State Probe
--    Allows AuthContext to detect real-time deactivation or account deletion
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_my_account_security_state()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_role text;
  v_is_active boolean;
  v_deactivation_reason text;
  v_student_status text;
  v_student_reason text;
  v_staff_status text;
  v_staff_reason text;
  v_banned_until timestamptz;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('exists', false, 'is_active', false);
  END IF;

  SELECT u.banned_until INTO v_banned_until
  FROM auth.users u
  WHERE u.id = v_uid;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('exists', false, 'is_active', false, 'reason', 'Account no longer exists.');
  END IF;

  SELECT ur.role, ur.is_active, ur.deactivation_reason
  INTO v_role, v_is_active, v_deactivation_reason
  FROM public.user_roles ur
  WHERE ur.user_id = v_uid;

  SELECT s.status, s.status_reason
  INTO v_student_status, v_student_reason
  FROM public.students s
  WHERE s.user_id = v_uid;

  SELECT sp.status, sp.status_reason
  INTO v_staff_status, v_staff_reason
  FROM public.staff_profiles sp
  WHERE sp.user_id = v_uid;

  RETURN jsonb_build_object(
    'exists', true,
    'user_id', v_uid,
    'role', COALESCE(v_role, CASE WHEN v_student_status IS NOT NULL THEN 'student' ELSE NULL END),
    'is_active', (
      COALESCE(v_is_active, true) = true
      AND (v_banned_until IS NULL OR v_banned_until <= now())
      AND COALESCE(v_student_status, 'approved') NOT IN ('suspended', 'rejected')
      AND COALESCE(v_staff_status, 'approved') NOT IN ('suspended', 'rejected')
    ),
    'student_status', v_student_status,
    'staff_status', v_staff_status,
    'reason', COALESCE(v_deactivation_reason, v_student_reason, v_staff_reason)
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 5. Lock Student Status Updates Strictly to Administrators (Block teachers)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_update_student_status(
  p_student_id uuid,
  p_new_status text,
  p_reason text DEFAULT NULL
)
RETURNS public.students
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_existing public.students%ROWTYPE;
  v_updated public.students%ROWTYPE;
  v_clean_status text := lower(trim(COALESCE(p_new_status, '')));
  v_clean_reason text := NULLIF(trim(COALESCE(p_reason, '')), '');
  v_actor_role text := public.current_user_role();
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Unauthorized: only designated administrators can activate, suspend, or reject student accounts.';
  END IF;

  IF v_clean_status NOT IN ('pending_approval', 'approved', 'rejected', 'suspended') THEN
    RAISE EXCEPTION 'Invalid student status: %', p_new_status;
  END IF;

  IF v_clean_status IN ('rejected', 'suspended') AND v_clean_reason IS NULL THEN
    RAISE EXCEPTION 'A reason is required when rejecting or suspending a student account.';
  END IF;

  SELECT *
  INTO v_existing
  FROM public.students
  WHERE id = p_student_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Student record not found.';
  END IF;

  UPDATE public.students
  SET
    status = v_clean_status,
    status_reason = v_clean_reason,
    verified_by = auth.uid(),
    verified_at = now()
  WHERE id = p_student_id
  RETURNING * INTO v_updated;

  INSERT INTO public.user_roles (
    user_id,
    role,
    is_active,
    deactivated_at,
    deactivated_by,
    deactivation_reason,
    assigned_by
  )
  VALUES (
    v_updated.user_id,
    'student',
    v_clean_status IN ('approved', 'pending_approval'),
    CASE WHEN v_clean_status IN ('suspended', 'rejected') THEN now() ELSE NULL END,
    CASE WHEN v_clean_status IN ('suspended', 'rejected') THEN auth.uid() ELSE NULL END,
    CASE WHEN v_clean_status IN ('suspended', 'rejected') THEN v_clean_reason ELSE NULL END,
    auth.uid()
  )
  ON CONFLICT (user_id)
  DO UPDATE SET
    is_active = EXCLUDED.is_active,
    deactivated_at = EXCLUDED.deactivated_at,
    deactivated_by = EXCLUDED.deactivated_by,
    deactivation_reason = EXCLUDED.deactivation_reason,
    updated_at = now();

  INSERT INTO public.audit_logs (
    actor_user_id,
    actor_role,
    action,
    target_table,
    target_id,
    old_values,
    new_values,
    reason
  )
  VALUES (
    auth.uid(),
    v_actor_role,
    'student_status_changed',
    'students',
    p_student_id,
    jsonb_build_object(
      'status', v_existing.status,
      'status_reason', v_existing.status_reason
    ),
    jsonb_build_object(
      'status', v_updated.status,
      'status_reason', v_updated.status_reason,
      'roll_number', v_updated.roll_number,
      'user_id', v_updated.user_id
    ),
    COALESCE(v_clean_reason, 'Status updated to ' || v_clean_status)
  );

  RETURN v_updated;
END;
$$;

-- Sync user_roles.is_active inside super_admin_review_staff_request
CREATE OR REPLACE FUNCTION public.super_admin_review_staff_request(
  p_staff_id uuid,
  p_new_status text,
  p_assigned_role text DEFAULT 'teacher',
  p_reason text DEFAULT NULL
)
RETURNS public.staff_profiles
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_existing public.staff_profiles%ROWTYPE;
  v_updated public.staff_profiles%ROWTYPE;
  v_clean_status text := lower(trim(COALESCE(p_new_status, '')));
  v_clean_role text := lower(trim(COALESCE(p_assigned_role, 'teacher')));
  v_clean_reason text := NULLIF(trim(COALESCE(p_reason, '')), '');
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Unauthorized: only the primary administrator can approve or manage faculty/admin accounts.';
  END IF;

  IF v_clean_status NOT IN ('approved', 'rejected', 'suspended') THEN
    RAISE EXCEPTION 'Invalid status: %. Must be approved, rejected, or suspended.', p_new_status;
  END IF;

  IF v_clean_status = 'approved' AND v_clean_role NOT IN ('teacher', 'admin') THEN
    RAISE EXCEPTION 'Invalid role: %. Must be teacher or admin.', p_assigned_role;
  END IF;

  IF v_clean_status IN ('rejected', 'suspended') AND v_clean_reason IS NULL THEN
    RAISE EXCEPTION 'A reason is required when rejecting or suspending a faculty/admin request.';
  END IF;

  SELECT *
  INTO v_existing
  FROM public.staff_profiles
  WHERE id = p_staff_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Faculty/staff registration record not found.';
  END IF;

  IF v_existing.user_id = auth.uid() THEN
    RAISE EXCEPTION 'You cannot modify your own primary administrator role.';
  END IF;

  UPDATE public.staff_profiles
  SET
    status = v_clean_status,
    assigned_role = CASE
      WHEN v_clean_status = 'approved' THEN v_clean_role
      ELSE NULL
    END,
    status_reason = v_clean_reason,
    reviewed_by = auth.uid(),
    reviewed_at = now()
  WHERE id = p_staff_id
  RETURNING * INTO v_updated;

  IF v_clean_status = 'approved' THEN
    UPDATE auth.users
    SET email_confirmed_at = COALESCE(email_confirmed_at, now())
    WHERE id = v_existing.user_id;

    INSERT INTO public.user_roles (user_id, role, is_active, deactivated_at, deactivated_by, deactivation_reason, assigned_by)
    VALUES (v_existing.user_id, v_clean_role, true, NULL, NULL, NULL, auth.uid())
    ON CONFLICT (user_id)
    DO UPDATE SET
      role = EXCLUDED.role,
      is_active = true,
      deactivated_at = NULL,
      deactivated_by = NULL,
      deactivation_reason = NULL,
      assigned_by = auth.uid(),
      updated_at = now();
  ELSE
    INSERT INTO public.user_roles (user_id, role, is_active, deactivated_at, deactivated_by, deactivation_reason, assigned_by)
    VALUES (v_existing.user_id, 'pending_staff', false, now(), auth.uid(), v_clean_reason, auth.uid())
    ON CONFLICT (user_id)
    DO UPDATE SET
      role = 'pending_staff',
      is_active = false,
      deactivated_at = now(),
      deactivated_by = auth.uid(),
      deactivation_reason = v_clean_reason,
      assigned_by = auth.uid(),
      updated_at = now();
  END IF;

  INSERT INTO public.audit_logs (
    actor_user_id,
    actor_role,
    action,
    target_table,
    target_id,
    old_values,
    new_values,
    reason
  )
  VALUES (
    auth.uid(),
    'super_admin',
    'staff_request_reviewed',
    'staff_profiles',
    p_staff_id,
    jsonb_build_object('status', v_existing.status, 'assigned_role', v_existing.assigned_role),
    jsonb_build_object(
      'status', v_updated.status,
      'assigned_role', v_updated.assigned_role,
      'email', v_updated.email,
      'user_id', v_existing.user_id
    ),
    COALESCE(v_clean_reason, 'Staff account ' || v_clean_status)
  );

  RETURN v_updated;
END;
$$;

-- ----------------------------------------------------------------------------
-- 6. Exclusive Admin User Management Directory, Activity & Lifecycle RPCs
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_list_all_users(
  p_search text DEFAULT NULL,
  p_role_filter text DEFAULT 'all',
  p_status_filter text DEFAULT 'all'
)
RETURNS TABLE (
  user_id uuid,
  email text,
  full_name text,
  identifier text,
  department text,
  role text,
  account_status text,
  is_active boolean,
  email_confirmed_at timestamptz,
  last_sign_in_at timestamptz,
  created_at timestamptz,
  deactivated_at timestamptz,
  status_reason text,
  is_primary_admin boolean,
  is_self boolean,
  exam_attempts_count bigint,
  published_results_count bigint
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_search text := NULLIF(trim(COALESCE(p_search, '')), '');
  v_role_filter text := lower(trim(COALESCE(p_role_filter, 'all')));
  v_status_filter text := lower(trim(COALESCE(p_status_filter, 'all')));
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Unauthorized: exclusive administrator access required.';
  END IF;

  RETURN QUERY
  SELECT
    u.id AS user_id,
    u.email::text AS email,
    COALESCE(s.full_name, sp.full_name, split_part(u.email, '@', 1))::text AS full_name,
    COALESCE(s.roll_number, sp.staff_code, '—')::text AS identifier,
    sp.department::text AS department,
    COALESCE(ur.role, CASE WHEN s.id IS NOT NULL THEN 'student' ELSE 'student' END)::text AS role,
    CASE
      WHEN ur.role = 'super_admin' THEN 'active'
      WHEN COALESCE(ur.is_active, true) = false
        OR COALESCE(s.status, sp.status) = 'suspended'
        OR (u.banned_until IS NOT NULL AND u.banned_until > now())
        THEN 'deactivated'
      WHEN COALESCE(s.status, sp.status) = 'rejected' THEN 'rejected'
      WHEN COALESCE(s.status, sp.status) = 'pending_approval' OR ur.role = 'pending_staff' THEN 'pending_approval'
      ELSE 'active'
    END::text AS account_status,
    (
      ur.role = 'super_admin'
      OR (
        COALESCE(ur.is_active, true) = true
        AND COALESCE(s.status, 'approved') NOT IN ('suspended', 'rejected')
        AND COALESCE(sp.status, 'approved') NOT IN ('suspended', 'rejected')
        AND (u.banned_until IS NULL OR u.banned_until <= now())
      )
    ) AS is_active,
    u.email_confirmed_at,
    u.last_sign_in_at,
    u.created_at,
    ur.deactivated_at,
    COALESCE(ur.deactivation_reason, s.status_reason, sp.status_reason)::text AS status_reason,
    (ur.role = 'super_admin') AS is_primary_admin,
    (u.id = auth.uid()) AS is_self,
    (
      SELECT count(*)
      FROM public.quiz_attempts qa
      WHERE qa.student_id = s.id
    ) AS exam_attempts_count,
    (
      SELECT count(*)
      FROM public.exam_results er
      WHERE er.student_id = s.id
        AND er.result_status = 'published'
    ) AS published_results_count
  FROM auth.users u
  LEFT JOIN public.user_roles ur ON ur.user_id = u.id
  LEFT JOIN public.students s ON s.user_id = u.id
  LEFT JOIN public.staff_profiles sp ON sp.user_id = u.id
  WHERE (
    v_role_filter = 'all'
    OR COALESCE(ur.role, 'student') = v_role_filter
  )
  AND (
    v_status_filter = 'all'
    OR (
      v_status_filter = 'active'
      AND (
        ur.role = 'super_admin'
        OR (
          COALESCE(ur.is_active, true) = true
          AND COALESCE(s.status, 'approved') = 'approved'
          AND COALESCE(sp.status, 'approved') = 'approved'
          AND (u.banned_until IS NULL OR u.banned_until <= now())
        )
      )
    )
    OR (
      v_status_filter = 'deactivated'
      AND (
        COALESCE(ur.is_active, true) = false
        OR COALESCE(s.status, sp.status) IN ('suspended', 'rejected')
        OR (u.banned_until IS NOT NULL AND u.banned_until > now())
      )
    )
    OR (
      v_status_filter = 'pending_approval'
      AND (COALESCE(s.status, sp.status) = 'pending_approval' OR ur.role = 'pending_staff')
    )
  )
  AND (
    v_search IS NULL
    OR u.email ILIKE '%' || v_search || '%'
    OR COALESCE(s.full_name, sp.full_name, '') ILIKE '%' || v_search || '%'
    OR COALESCE(s.roll_number, sp.staff_code, '') ILIKE '%' || v_search || '%'
  )
  ORDER BY
    CASE COALESCE(ur.role, 'student')
      WHEN 'super_admin' THEN 1
      WHEN 'admin' THEN 2
      WHEN 'teacher' THEN 3
      WHEN 'pending_staff' THEN 4
      ELSE 5
    END,
    u.created_at DESC;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_get_user_activity(
  p_target_user_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_user_email text;
  v_student_id uuid;
  v_audit_logs jsonb := '[]'::jsonb;
  v_security_events jsonb := '[]'::jsonb;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Unauthorized: exclusive administrator access required.';
  END IF;

  SELECT u.email INTO v_user_email FROM auth.users u WHERE u.id = p_target_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target account not found.';
  END IF;

  SELECT s.id INTO v_student_id FROM public.students s WHERE s.user_id = p_target_user_id;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', al.id,
        'action', al.action,
        'target_table', al.target_table,
        'actor_role', al.actor_role,
        'reason', al.reason,
        'new_values', al.new_values,
        'created_at', al.created_at
      )
      ORDER BY al.created_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_audit_logs
  FROM (
    SELECT *
    FROM public.audit_logs
    WHERE target_id = p_target_user_id
       OR (v_student_id IS NOT NULL AND target_id = v_student_id)
       OR actor_user_id = p_target_user_id
       OR new_values ->> 'email' = lower(v_user_email)
    ORDER BY created_at DESC
    LIMIT 25
  ) al;

  IF v_student_id IS NOT NULL THEN
    SELECT COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'id', ese.id,
          'event_type', ese.event_type,
          'warning_number', ese.warning_number,
          'occurred_at', ese.occurred_at
        )
        ORDER BY ese.occurred_at DESC
      ),
      '[]'::jsonb
    )
    INTO v_security_events
    FROM (
      SELECT ese.id, ese.event_type, ese.warning_number, ese.occurred_at
      FROM public.exam_security_events ese
      WHERE ese.student_id = v_student_id
      ORDER BY ese.occurred_at DESC
      LIMIT 20
    ) ese;
  END IF;

  RETURN jsonb_build_object(
    'user_id', p_target_user_id,
    'email', v_user_email,
    'audit_logs', v_audit_logs,
    'security_events', v_security_events
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_set_user_active_state(
  p_target_user_id uuid,
  p_is_active boolean,
  p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_actor_role text := public.current_user_role();
  v_target_email text;
  v_target_role text;
  v_clean_reason text := NULLIF(trim(COALESCE(p_reason, '')), '');
  v_student public.students%ROWTYPE;
  v_staff public.staff_profiles%ROWTYPE;
  v_next_role text;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Unauthorized: exclusive administrator permission required.';
  END IF;

  IF p_target_user_id IS NULL THEN
    RAISE EXCEPTION 'Target user ID is required.';
  END IF;

  IF p_target_user_id = auth.uid() THEN
    RAISE EXCEPTION 'Security policy: you cannot deactivate or alter your own logged-in administrator account.';
  END IF;

  SELECT u.email INTO v_target_email FROM auth.users u WHERE u.id = p_target_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target user account was not found.';
  END IF;

  SELECT ur.role INTO v_target_role FROM public.user_roles ur WHERE ur.user_id = p_target_user_id;
  v_target_role := COALESCE(v_target_role, 'student');

  IF v_target_role = 'super_admin' THEN
    RAISE EXCEPTION 'Security policy: the primary administrator account cannot be deactivated or modified.';
  END IF;

  IF v_target_role IN ('admin', 'teacher', 'pending_staff') AND NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Unauthorized: only the primary administrator can activate or deactivate staff/admin accounts.';
  END IF;

  IF NOT p_is_active AND v_clean_reason IS NULL THEN
    RAISE EXCEPTION 'A reason is required when deactivating an account.';
  END IF;

  SELECT * INTO v_student FROM public.students WHERE user_id = p_target_user_id FOR UPDATE;
  SELECT * INTO v_staff FROM public.staff_profiles WHERE user_id = p_target_user_id FOR UPDATE;

  IF v_staff.id IS NOT NULL THEN
    IF p_is_active THEN
      v_next_role := COALESCE(v_staff.assigned_role, v_staff.requested_role, CASE WHEN v_target_role IN ('admin', 'teacher') THEN v_target_role ELSE 'teacher' END);
      UPDATE public.staff_profiles
      SET
        status = 'approved',
        assigned_role = v_next_role,
        status_reason = COALESCE(v_clean_reason, 'Restored / Activated by administrator'),
        reviewed_by = auth.uid(),
        reviewed_at = now()
      WHERE id = v_staff.id;
    ELSE
      v_next_role := 'pending_staff';
      UPDATE public.staff_profiles
      SET
        status = 'suspended',
        assigned_role = NULL,
        status_reason = v_clean_reason,
        reviewed_by = auth.uid(),
        reviewed_at = now()
      WHERE id = v_staff.id;
    END IF;
  ELSE
    v_next_role := CASE WHEN v_target_role IN ('admin', 'teacher') THEN v_target_role ELSE 'student' END;
  END IF;

  IF v_student.id IS NOT NULL THEN
    UPDATE public.students
    SET
      status = CASE WHEN p_is_active THEN 'approved' ELSE 'suspended' END,
      status_reason = CASE WHEN p_is_active THEN COALESCE(v_clean_reason, 'Activated by administrator') ELSE v_clean_reason END,
      verified_by = auth.uid(),
      verified_at = CASE WHEN p_is_active THEN COALESCE(verified_at, now()) ELSE verified_at END
    WHERE id = v_student.id;
  END IF;

  INSERT INTO public.user_roles (
    user_id,
    role,
    is_active,
    deactivated_at,
    deactivated_by,
    deactivation_reason,
    assigned_by
  )
  VALUES (
    p_target_user_id,
    COALESCE(v_next_role, v_target_role),
    p_is_active,
    CASE WHEN p_is_active THEN NULL ELSE now() END,
    CASE WHEN p_is_active THEN NULL ELSE auth.uid() END,
    CASE WHEN p_is_active THEN NULL ELSE v_clean_reason END,
    auth.uid()
  )
  ON CONFLICT (user_id)
  DO UPDATE SET
    role = EXCLUDED.role,
    is_active = EXCLUDED.is_active,
    deactivated_at = EXCLUDED.deactivated_at,
    deactivated_by = EXCLUDED.deactivated_by,
    deactivation_reason = EXCLUDED.deactivation_reason,
    assigned_by = auth.uid(),
    updated_at = now();

  -- Staff/admin direct login excludes normal OTP checks; auto-confirm email when activated
  IF p_is_active AND COALESCE(v_next_role, v_target_role) IN ('admin', 'teacher') THEN
    UPDATE auth.users
    SET email_confirmed_at = COALESCE(email_confirmed_at, now())
    WHERE id = p_target_user_id;
  END IF;

  INSERT INTO public.audit_logs (
    actor_user_id,
    actor_role,
    action,
    target_table,
    target_id,
    old_values,
    new_values,
    reason
  )
  VALUES (
    auth.uid(),
    v_actor_role,
    CASE WHEN p_is_active THEN 'user_account_activated' ELSE 'user_account_deactivated' END,
    'user_roles',
    p_target_user_id,
    jsonb_build_object('email', lower(v_target_email), 'role', v_target_role),
    jsonb_build_object('email', lower(v_target_email), 'role', COALESCE(v_next_role, v_target_role), 'is_active', p_is_active),
    COALESCE(v_clean_reason, CASE WHEN p_is_active THEN 'Account activated/restored' ELSE 'Account deactivated' END)
  );

  RETURN jsonb_build_object(
    'user_id', p_target_user_id,
    'email', lower(v_target_email),
    'role', COALESCE(v_next_role, v_target_role),
    'is_active', p_is_active,
    'reason', v_clean_reason
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_purge_user_domain_data(
  p_target_user_id uuid,
  p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_actor_role text := public.current_user_role();
  v_target_email text;
  v_target_role text;
  v_clean_reason text := NULLIF(trim(COALESCE(p_reason, '')), '');
  v_student public.students%ROWTYPE;
  v_staff public.staff_profiles%ROWTYPE;
  v_attempts_deleted bigint := 0;
  v_results_deleted bigint := 0;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Unauthorized: exclusive administrator permission required for permanent deletion.';
  END IF;

  IF p_target_user_id IS NULL THEN
    RAISE EXCEPTION 'Target user ID is required.';
  END IF;

  IF p_target_user_id = auth.uid() THEN
    RAISE EXCEPTION 'Security policy: you cannot delete your own logged-in administrator account.';
  END IF;

  SELECT u.email INTO v_target_email FROM auth.users u WHERE u.id = p_target_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target user account does not exist.';
  END IF;

  SELECT ur.role INTO v_target_role FROM public.user_roles ur WHERE ur.user_id = p_target_user_id;
  v_target_role := COALESCE(v_target_role, 'student');

  IF v_target_role = 'super_admin' THEN
    RAISE EXCEPTION 'Security policy: primary administrator account cannot be permanently deleted.';
  END IF;

  IF v_target_role IN ('admin', 'teacher', 'pending_staff') AND NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Unauthorized: only the primary administrator can permanently delete staff/admin accounts.';
  END IF;

  IF v_clean_reason IS NULL THEN
    RAISE EXCEPTION 'Deletion reason is required for audit compliance.';
  END IF;

  SELECT * INTO v_student FROM public.students WHERE user_id = p_target_user_id FOR UPDATE;
  SELECT * INTO v_staff FROM public.staff_profiles WHERE user_id = p_target_user_id FOR UPDATE;

  IF v_student.id IS NOT NULL THEN
    SELECT count(*) INTO v_attempts_deleted FROM public.quiz_attempts WHERE student_id = v_student.id;
    SELECT count(*) INTO v_results_deleted FROM public.exam_results WHERE student_id = v_student.id;
  END IF;

  -- Preserve actor email snapshot on publication logs before removing user
  UPDATE public.result_publications
  SET acted_by_email = COALESCE(acted_by_email, lower(v_target_email))
  WHERE acted_by = p_target_user_id;

  -- Write immutable audit record before cascade deletes
  INSERT INTO public.audit_logs (
    actor_user_id,
    actor_role,
    action,
    target_table,
    target_id,
    old_values,
    new_values,
    reason
  )
  VALUES (
    auth.uid(),
    v_actor_role,
    'user_account_permanently_deleted',
    'user_roles',
    p_target_user_id,
    jsonb_build_object(
      'email', lower(v_target_email),
      'role', v_target_role,
      'roll_number', v_student.roll_number,
      'staff_code', v_staff.staff_code,
      'full_name', COALESCE(v_student.full_name, v_staff.full_name),
      'attempts_removed', v_attempts_deleted,
      'results_removed', v_results_deleted
    ),
    jsonb_build_object('permanently_deleted', true),
    v_clean_reason
  );

  DELETE FROM public.students WHERE user_id = p_target_user_id;
  DELETE FROM public.staff_profiles WHERE user_id = p_target_user_id;
  DELETE FROM public.user_roles WHERE user_id = p_target_user_id;

  RETURN jsonb_build_object(
    'purged_user_id', p_target_user_id,
    'email', lower(v_target_email),
    'role', v_target_role,
    'attempts_removed', v_attempts_deleted,
    'results_removed', v_results_deleted
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 7. Defense-in-Depth: REVOKE PUBLIC/anon EXECUTE across 015, 016, 017 & 018
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_sig text;
  v_sigs text[] := ARRAY[
    'public.student_init_exam_security_session(uuid, text)',
    'public.student_record_exam_security_event(uuid, text, text, jsonb, text, jsonb)',
    'public.student_sync_exam_security_events(uuid, jsonb, jsonb, text)',
    'public.student_get_assignment_security_lock(uuid)',
    'public.admin_get_exam_security_policy(uuid)',
    'public.admin_upsert_exam_security_policy(uuid, integer, integer, boolean, boolean)',
    'public.admin_get_security_overview(uuid)',
    'public.admin_get_security_monitor_rows(uuid, text, text)',
    'public.admin_get_attempt_security_events(uuid)',
    'public.student_verify_exam_session(uuid, text, text, jsonb)',
    'public.student_verify_question_access(uuid, uuid)',
    'public.admin_upsert_exam_security_policy_v2(uuid, integer, integer, boolean, boolean, boolean, boolean, integer, integer, boolean, integer, integer)',
    'public.admin_get_security_intelligence_summary(uuid)',
    'public.admin_get_security_alerts(text, integer)',
    'public.admin_acknowledge_security_alert(uuid, text)',
    'public.admin_save_attempt_ai_risk(uuid, text, integer, text)',
    'public.admin_get_security_monitor_rows_v2(uuid, text, text)',
    'public.admin_apply_security_retention(uuid)',
    'public.get_my_account_security_state()',
    'public.admin_list_all_users(text, text, text)',
    'public.admin_get_user_activity(uuid)',
    'public.admin_set_user_active_state(uuid, boolean, text)',
    'public.admin_purge_user_domain_data(uuid, text)'
  ];
BEGIN
  FOREACH v_sig IN ARRAY v_sigs LOOP
    IF to_regprocedure(v_sig) IS NOT NULL THEN
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon;', v_sig);
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated;', v_sig);
    END IF;
  END LOOP;
END;
$$;
