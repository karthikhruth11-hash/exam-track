-- ============================================================================
-- Phase 4 Update 004b: Super Admin & Multi-Admin Access Support
-- Enables super_admin role while using the standard Admin Login (/admin/login).
-- ============================================================================

-- 1. Expand user_roles check constraint to include super_admin
ALTER TABLE public.user_roles
  DROP CONSTRAINT IF EXISTS user_roles_role_check;

ALTER TABLE public.user_roles
  ADD CONSTRAINT user_roles_role_check
  CHECK (role IN ('student', 'teacher', 'admin', 'super_admin'));

-- 2. Update role helper functions
CREATE OR REPLACE FUNCTION public.is_staff()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(public.current_user_role() IN ('super_admin', 'admin', 'teacher'), false);
$$;

CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(public.current_user_role() IN ('super_admin', 'admin'), false);
$$;

CREATE OR REPLACE FUNCTION public.is_super_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(public.current_user_role() = 'super_admin', false);
$$;

-- 3. Update SQL-Editor-only staff assignment helper
CREATE OR REPLACE FUNCTION public.assign_staff_role(
  p_email text,
  p_role text DEFAULT 'admin'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_user_id uuid;
  v_clean_email text := lower(trim(COALESCE(p_email, '')));
  v_clean_role text := lower(trim(COALESCE(p_role, '')));
BEGIN
  IF v_clean_role NOT IN ('super_admin', 'admin', 'teacher') THEN
    RAISE EXCEPTION 'Invalid staff role: %. Must be super_admin, admin, or teacher.', p_role;
  END IF;

  SELECT id INTO v_user_id
  FROM auth.users
  WHERE lower(email) = v_clean_email
  LIMIT 1;

  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'No Supabase Auth user found with email %', p_email;
  END IF;

  -- Confirm auth email if it was created while Confirm Email was pending
  UPDATE auth.users
  SET email_confirmed_at = COALESCE(email_confirmed_at, now())
  WHERE id = v_user_id;

  -- Remove any accidental student profile created via /register before staff promotion
  DELETE FROM public.students WHERE user_id = v_user_id;

  INSERT INTO public.user_roles (user_id, role)
  VALUES (v_user_id, v_clean_role)
  ON CONFLICT (user_id)
  DO UPDATE SET role = EXCLUDED.role, updated_at = now();

  INSERT INTO public.audit_logs (
    actor_user_id,
    actor_role,
    action,
    target_table,
    target_id,
    new_values,
    reason
  )
  VALUES (
    v_user_id,
    'system',
    'staff_role_assigned',
    'user_roles',
    v_user_id,
    jsonb_build_object('email', v_clean_email, 'role', v_clean_role),
    'Assigned via SQL administrative setup'
  );

  RETURN jsonb_build_object('user_id', v_user_id, 'email', v_clean_email, 'role', v_clean_role);
END;
$$;

REVOKE ALL ON FUNCTION public.assign_staff_role(text, text) FROM PUBLIC, anon, authenticated;

-- 4. Super-Admin-only RPCs to list and manage additional admin/teacher accounts
CREATE OR REPLACE FUNCTION public.super_admin_list_staff()
RETURNS TABLE (
  user_id uuid,
  email text,
  role text,
  created_at timestamptz,
  updated_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, auth
AS $$
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Unauthorized: restricted access.';
  END IF;

  RETURN QUERY
  SELECT
    ur.user_id,
    u.email::text,
    ur.role,
    ur.created_at,
    ur.updated_at
  FROM public.user_roles ur
  JOIN auth.users u ON u.id = ur.user_id
  WHERE ur.role IN ('super_admin', 'admin', 'teacher')
  ORDER BY
    CASE ur.role
      WHEN 'super_admin' THEN 1
      WHEN 'admin' THEN 2
      ELSE 3
    END,
    ur.created_at ASC;
END;
$$;

CREATE OR REPLACE FUNCTION public.super_admin_set_staff_role(
  p_email text,
  p_role text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_target_user_id uuid;
  v_clean_email text := lower(trim(COALESCE(p_email, '')));
  v_clean_role text := lower(trim(COALESCE(p_role, '')));
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Unauthorized: only the primary administrator can manage admin access.';
  END IF;

  IF v_clean_role NOT IN ('admin', 'teacher', 'student') THEN
    RAISE EXCEPTION 'Invalid role %. Allowed values: admin, teacher, student (revoke).', p_role;
  END IF;

  SELECT id INTO v_target_user_id
  FROM auth.users
  WHERE lower(email) = v_clean_email
  LIMIT 1;

  IF v_target_user_id IS NULL THEN
    RAISE EXCEPTION 'No registered Supabase Auth user found with email %.', p_email;
  END IF;

  IF v_target_user_id = auth.uid() THEN
    RAISE EXCEPTION 'You cannot demote your own primary administrator account.';
  END IF;

  IF v_clean_role IN ('admin', 'teacher') THEN
    DELETE FROM public.students WHERE user_id = v_target_user_id;
  END IF;

  INSERT INTO public.user_roles (user_id, role, assigned_by)
  VALUES (v_target_user_id, v_clean_role, auth.uid())
  ON CONFLICT (user_id)
  DO UPDATE SET
    role = EXCLUDED.role,
    assigned_by = auth.uid(),
    updated_at = now();

  INSERT INTO public.audit_logs (
    actor_user_id,
    actor_role,
    action,
    target_table,
    target_id,
    new_values,
    reason
  )
  VALUES (
    auth.uid(),
    'super_admin',
    'staff_access_updated',
    'user_roles',
    v_target_user_id,
    jsonb_build_object('email', v_clean_email, 'role', v_clean_role),
    'Updated via Admin Access panel'
  );

  RETURN jsonb_build_object('user_id', v_target_user_id, 'email', v_clean_email, 'role', v_clean_role);
END;
$$;

GRANT EXECUTE ON FUNCTION public.is_super_admin() TO authenticated;
GRANT EXECUTE ON FUNCTION public.super_admin_list_staff() TO authenticated;
GRANT EXECUTE ON FUNCTION public.super_admin_set_staff_role(text, text) TO authenticated;

-- 5. Authorize karthikhruth@gmail.com as primary administrator
SELECT public.assign_staff_role('karthikhruth@gmail.com', 'super_admin');
