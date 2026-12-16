-- ============================================================================
-- Phase 4 Update 004c: Faculty / Admin Registration & Super Admin Approval Flow
-- Ensures new faculty/admin accounts require Super Admin approval before login.
-- ============================================================================

-- 1. Allow 'pending_staff' role in user_roles (zero admin permissions until approved)
ALTER TABLE public.user_roles
  DROP CONSTRAINT IF EXISTS user_roles_role_check;

ALTER TABLE public.user_roles
  ADD CONSTRAINT user_roles_role_check
  CHECK (role IN ('student', 'teacher', 'admin', 'super_admin', 'pending_staff'));

-- 2. Create staff_profiles table for faculty / admin registration & approval
CREATE TABLE IF NOT EXISTS public.staff_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE,
  staff_code text NOT NULL CHECK (char_length(trim(staff_code)) >= 2),
  full_name text NOT NULL CHECK (char_length(trim(full_name)) >= 2),
  email text NOT NULL CHECK (position('@' in email) > 1),
  department text,
  requested_role text NOT NULL DEFAULT 'teacher'
    CHECK (requested_role IN ('teacher', 'admin')),
  assigned_role text
    CHECK (assigned_role IS NULL OR assigned_role IN ('teacher', 'admin')),
  status text NOT NULL DEFAULT 'pending_approval'
    CHECK (status IN ('pending_approval', 'approved', 'rejected', 'suspended')),
  status_reason text,
  reviewed_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_staff_profiles_code_ci
  ON public.staff_profiles (upper(trim(staff_code)));

CREATE UNIQUE INDEX IF NOT EXISTS uq_staff_profiles_email_ci
  ON public.staff_profiles (lower(trim(email)));

CREATE INDEX IF NOT EXISTS idx_staff_profiles_status
  ON public.staff_profiles (status, created_at DESC);

CREATE OR REPLACE FUNCTION public.normalize_staff_fields()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.staff_code = upper(trim(NEW.staff_code));
  NEW.full_name = trim(regexp_replace(NEW.full_name, '\s+', ' ', 'g'));
  NEW.email = lower(trim(NEW.email));
  NEW.department = NULLIF(trim(COALESCE(NEW.department, '')), '');
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_staff_profiles_normalize ON public.staff_profiles;
CREATE TRIGGER trg_staff_profiles_normalize
  BEFORE INSERT OR UPDATE ON public.staff_profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.normalize_staff_fields();

DROP TRIGGER IF EXISTS trg_staff_profiles_updated_at ON public.staff_profiles;
CREATE TRIGGER trg_staff_profiles_updated_at
  BEFORE UPDATE ON public.staff_profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- Enable RLS on staff_profiles
ALTER TABLE public.staff_profiles ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS staff_profiles_select_own_or_super_admin ON public.staff_profiles;
CREATE POLICY staff_profiles_select_own_or_super_admin
  ON public.staff_profiles FOR SELECT
  TO authenticated
  USING (user_id = auth.uid() OR public.is_super_admin());

DROP POLICY IF EXISTS staff_profiles_manage_super_admin ON public.staff_profiles;
CREATE POLICY staff_profiles_manage_super_admin
  ON public.staff_profiles FOR ALL
  TO authenticated
  USING (public.is_super_admin())
  WITH CHECK (public.is_super_admin());

-- 3. Update auth signup trigger to handle both student and pending faculty/admin signups
CREATE OR REPLACE FUNCTION public.handle_new_auth_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_account_type text := lower(trim(COALESCE(NEW.raw_user_meta_data ->> 'account_type', '')));
  v_roll_number text := upper(trim(COALESCE(NEW.raw_user_meta_data ->> 'roll_number', '')));
  v_staff_code text := upper(trim(COALESCE(NEW.raw_user_meta_data ->> 'staff_code', '')));
  v_full_name text := trim(regexp_replace(COALESCE(NEW.raw_user_meta_data ->> 'full_name', ''), '\s+', ' ', 'g'));
  v_department text := NULLIF(trim(COALESCE(NEW.raw_user_meta_data ->> 'department', '')), '');
  v_requested_role text := lower(trim(COALESCE(NEW.raw_user_meta_data ->> 'requested_role', 'teacher')));
  v_clean_email text := lower(trim(NEW.email));
BEGIN
  IF v_account_type = 'staff' OR v_staff_code <> '' THEN
    IF v_staff_code = '' OR v_full_name = '' THEN
      RAISE EXCEPTION 'Faculty/Staff ID and Full Name are required for staff registration.';
    END IF;

    IF v_requested_role NOT IN ('teacher', 'admin') THEN
      v_requested_role := 'teacher';
    END IF;

    IF EXISTS (SELECT 1 FROM public.students WHERE lower(trim(email)) = v_clean_email) THEN
      RAISE EXCEPTION 'This email address is already registered as a student.';
    END IF;

    -- Always assign 'pending_staff' (no administrative privileges until Super Admin approves)
    INSERT INTO public.user_roles (user_id, role)
    VALUES (NEW.id, 'pending_staff')
    ON CONFLICT (user_id) DO NOTHING;

    INSERT INTO public.staff_profiles (
      user_id,
      staff_code,
      full_name,
      email,
      department,
      requested_role,
      status
    )
    VALUES (
      NEW.id,
      v_staff_code,
      v_full_name,
      v_clean_email,
      v_department,
      v_requested_role,
      'pending_approval'
    );

  ELSIF v_roll_number <> '' THEN
    IF v_full_name = '' THEN
      RAISE EXCEPTION 'Student full name is required for registration.';
    END IF;

    IF EXISTS (SELECT 1 FROM public.staff_profiles WHERE lower(trim(email)) = v_clean_email) THEN
      RAISE EXCEPTION 'This email address is already registered as faculty/staff.';
    END IF;

    INSERT INTO public.user_roles (user_id, role)
    VALUES (NEW.id, 'student')
    ON CONFLICT (user_id) DO NOTHING;

    INSERT INTO public.students (user_id, roll_number, full_name, email, status)
    VALUES (NEW.id, v_roll_number, v_full_name, v_clean_email, 'pending_approval');
  END IF;

  RETURN NEW;
END;
$$;

-- 4. Update student availability check so staff emails cannot collide either
CREATE OR REPLACE FUNCTION public.check_registration_availability(
  p_roll_number text,
  p_email text
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_roll text := upper(trim(COALESCE(p_roll_number, '')));
  v_email text := lower(trim(COALESCE(p_email, '')));
  v_roll_taken boolean := false;
  v_email_taken boolean := false;
BEGIN
  IF v_roll <> '' THEN
    SELECT EXISTS (
      SELECT 1 FROM public.students WHERE upper(trim(roll_number)) = v_roll
    ) INTO v_roll_taken;
  END IF;

  IF v_email <> '' THEN
    SELECT (
      EXISTS (SELECT 1 FROM public.students WHERE lower(trim(email)) = v_email)
      OR EXISTS (SELECT 1 FROM public.staff_profiles WHERE lower(trim(email)) = v_email)
    ) INTO v_email_taken;
  END IF;

  RETURN jsonb_build_object(
    'roll_available', NOT v_roll_taken,
    'email_available', NOT v_email_taken
  );
END;
$$;

-- 5. Public check for Faculty / Staff registration uniqueness
CREATE OR REPLACE FUNCTION public.check_staff_registration_availability(
  p_staff_code text,
  p_email text
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_code text := upper(trim(COALESCE(p_staff_code, '')));
  v_email text := lower(trim(COALESCE(p_email, '')));
  v_code_taken boolean := false;
  v_email_taken boolean := false;
BEGIN
  IF v_code <> '' THEN
    SELECT EXISTS (
      SELECT 1 FROM public.staff_profiles WHERE upper(trim(staff_code)) = v_code
    ) INTO v_code_taken;
  END IF;

  IF v_email <> '' THEN
    SELECT (
      EXISTS (SELECT 1 FROM public.staff_profiles WHERE lower(trim(email)) = v_email)
      OR EXISTS (SELECT 1 FROM public.students WHERE lower(trim(email)) = v_email)
    ) INTO v_email_taken;
  END IF;

  RETURN jsonb_build_object(
    'staff_code_available', NOT v_code_taken,
    'email_available', NOT v_email_taken
  );
END;
$$;

-- 6. Super-Admin-only RPCs to list and approve/reject/suspend faculty/admin registrations
CREATE OR REPLACE FUNCTION public.super_admin_list_staff_requests()
RETURNS TABLE (
  id uuid,
  user_id uuid,
  staff_code text,
  full_name text,
  email text,
  department text,
  requested_role text,
  assigned_role text,
  status text,
  status_reason text,
  reviewed_at timestamptz,
  created_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Unauthorized: restricted to primary administrator.';
  END IF;

  RETURN QUERY
  SELECT
    sp.id,
    sp.user_id,
    sp.staff_code,
    sp.full_name,
    sp.email,
    sp.department,
    sp.requested_role,
    sp.assigned_role,
    sp.status,
    sp.status_reason,
    sp.reviewed_at,
    sp.created_at
  FROM public.staff_profiles sp
  ORDER BY
    CASE sp.status
      WHEN 'pending_approval' THEN 1
      WHEN 'approved' THEN 2
      WHEN 'suspended' THEN 3
      ELSE 4
    END,
    sp.created_at DESC;
END;
$$;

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

    INSERT INTO public.user_roles (user_id, role, assigned_by)
    VALUES (v_existing.user_id, v_clean_role, auth.uid())
    ON CONFLICT (user_id)
    DO UPDATE SET
      role = EXCLUDED.role,
      assigned_by = auth.uid(),
      updated_at = now();
  ELSE
    INSERT INTO public.user_roles (user_id, role, assigned_by)
    VALUES (v_existing.user_id, 'pending_staff', auth.uid())
    ON CONFLICT (user_id)
    DO UPDATE SET
      role = 'pending_staff',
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
      'email', v_updated.email
    ),
    COALESCE(v_clean_reason, 'Staff account ' || v_clean_status)
  );

  RETURN v_updated;
END;
$$;

GRANT EXECUTE ON FUNCTION public.check_staff_registration_availability(text, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.super_admin_list_staff_requests() TO authenticated;
GRANT EXECUTE ON FUNCTION public.super_admin_review_staff_request(uuid, text, text, text) TO authenticated;
