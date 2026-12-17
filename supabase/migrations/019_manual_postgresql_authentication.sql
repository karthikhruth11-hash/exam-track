-- ============================================================================
-- Migration 019: Manual PostgreSQL Authentication & Session Management
-- Replaces Supabase GoTrue (supabase.auth) completely with server-verified
-- bcrypt credentials and opaque 256-bit SHA-256 session tokens in PostgreSQL.
-- Preserves all existing registered users, roles, exams, results, and RLS.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ----------------------------------------------------------------------------
-- 0. Ensure lifecycle columns exist even if Migration 018 was not applied yet
-- ----------------------------------------------------------------------------
ALTER TABLE public.user_roles
  DROP CONSTRAINT IF EXISTS user_roles_role_check;

ALTER TABLE public.user_roles
  ADD CONSTRAINT user_roles_role_check
  CHECK (role IN ('student', 'teacher', 'admin', 'super_admin', 'pending_staff'));

ALTER TABLE public.user_roles
  ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS deactivated_at timestamptz,
  ADD COLUMN IF NOT EXISTS deactivated_by uuid,
  ADD COLUMN IF NOT EXISTS deactivation_reason text;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'result_publications'
      AND column_name = 'acted_by'
      AND is_nullable = 'NO'
  ) THEN
    ALTER TABLE public.result_publications ALTER COLUMN acted_by DROP NOT NULL;
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 1. Standalone Manual User Directory & Session Store (Zero REST direct access)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.app_users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL CHECK (position('@' in email) > 1),
  password_hash text NOT NULL CHECK (char_length(password_hash) >= 20),
  account_type text NOT NULL DEFAULT 'student'
    CHECK (account_type IN ('student', 'staff')),
  is_active boolean NOT NULL DEFAULT true,
  last_login_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_app_users_email_ci
  ON public.app_users (lower(email));

CREATE INDEX IF NOT EXISTS idx_app_users_active
  ON public.app_users (is_active, account_type);

DROP TRIGGER IF EXISTS trg_app_users_updated_at ON public.app_users;
CREATE TRIGGER trg_app_users_updated_at
  BEFORE UPDATE ON public.app_users
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.manual_auth_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.app_users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_manual_auth_sessions_lookup
  ON public.manual_auth_sessions (user_id, revoked_at, expires_at);

ALTER TABLE public.app_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.manual_auth_sessions ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.app_users FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.manual_auth_sessions FROM PUBLIC, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 2. Disconnect GoTrue auth.users Trigger & Migrate Existing Accounts Safely
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('auth.users') IS NOT NULL THEN
    EXECUTE 'DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users';

    INSERT INTO public.app_users (
      id,
      email,
      password_hash,
      account_type,
      is_active,
      last_login_at,
      created_at,
      updated_at
    )
    SELECT DISTINCT ON (lower(trim(u.email)))
      u.id,
      lower(trim(u.email)),
      COALESCE(
        NULLIF(u.encrypted_password, ''),
        crypt(encode(gen_random_bytes(24), 'hex'), gen_salt('bf', 10))
      ),
      CASE
        WHEN lower(trim(u.email)) = 'karthikhruth@gmail.com'
          OR EXISTS (
            SELECT 1 FROM public.user_roles ur
            WHERE ur.user_id = u.id
              AND ur.role IN ('super_admin', 'admin', 'teacher', 'pending_staff')
          )
          OR EXISTS (
            SELECT 1 FROM public.staff_profiles sp
            WHERE sp.user_id = u.id
          )
        THEN 'staff'
        ELSE 'student'
      END,
      (
        (u.banned_until IS NULL OR u.banned_until <= now())
        AND COALESCE((SELECT ur.is_active FROM public.user_roles ur WHERE ur.user_id = u.id LIMIT 1), true)
      ),
      u.last_sign_in_at,
      COALESCE(u.created_at, now()),
      COALESCE(u.updated_at, u.created_at, now())
    FROM auth.users u
    WHERE NULLIF(trim(u.email), '') IS NOT NULL
    ORDER BY
      lower(trim(u.email)),
      EXISTS (SELECT 1 FROM public.user_roles ur WHERE ur.user_id = u.id) DESC,
      u.last_sign_in_at DESC NULLS LAST,
      u.created_at ASC
    ON CONFLICT (id) DO UPDATE SET
      email = EXCLUDED.email,
      password_hash = CASE
        WHEN public.app_users.password_hash IS NOT NULL
          AND char_length(public.app_users.password_hash) >= 20
        THEN public.app_users.password_hash
        ELSE EXCLUDED.password_hash
      END,
      last_login_at = COALESCE(public.app_users.last_login_at, EXCLUDED.last_login_at);
  END IF;
END $$;

-- Ensure primary super_admin retains super_admin role cleanly
DO $$
DECLARE
  v_super_id uuid;
BEGIN
  SELECT id INTO v_super_id
  FROM public.app_users
  WHERE lower(email) = 'karthikhruth@gmail.com'
  LIMIT 1;

  IF v_super_id IS NOT NULL THEN
    UPDATE public.app_users
    SET account_type = 'staff', is_active = true
    WHERE id = v_super_id;

    INSERT INTO public.user_roles (user_id, role, is_active, assigned_by)
    VALUES (v_super_id, 'super_admin', true, v_super_id)
    ON CONFLICT (user_id) DO UPDATE SET
      role = 'super_admin',
      is_active = true,
      deactivated_at = NULL,
      deactivated_by = NULL,
      deactivation_reason = NULL;
  END IF;
END $$;

-- Repoint all public foreign keys currently referencing auth.users(id) -> public.app_users(id)
DO $$
DECLARE
  r RECORD;
  v_col_list text;
  v_on_delete text;
BEGIN
  IF to_regclass('auth.users') IS NULL THEN
    RETURN;
  END IF;

  FOR r IN
    SELECT
      c.oid AS con_oid,
      c.conname,
      n.nspname AS schema_name,
      cls.relname AS table_name,
      c.conkey,
      c.confdeltype
    FROM pg_catalog.pg_constraint c
    JOIN pg_catalog.pg_class cls ON cls.oid = c.conrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = cls.relnamespace
    WHERE c.contype = 'f'
      AND n.nspname = 'public'
      AND c.confrelid = 'auth.users'::regclass
  LOOP
    SELECT string_agg(quote_ident(a.attname), ', ' ORDER BY k.ord)
    INTO v_col_list
    FROM unnest(r.conkey) WITH ORDINALITY AS k(attnum, ord)
    JOIN pg_catalog.pg_attribute a
      ON a.attrelid = (format('%I.%I', r.schema_name, r.table_name))::regclass
     AND a.attnum = k.attnum;

    IF r.table_name = 'result_publications' AND v_col_list = 'acted_by' THEN
      v_on_delete := 'ON DELETE SET NULL';
    ELSE
      v_on_delete := CASE r.confdeltype
        WHEN 'c' THEN 'ON DELETE CASCADE'
        WHEN 'n' THEN 'ON DELETE SET NULL'
        WHEN 'r' THEN 'ON DELETE RESTRICT'
        WHEN 'd' THEN 'ON DELETE SET DEFAULT'
        ELSE ''
      END;
    END IF;

    EXECUTE format(
      'ALTER TABLE %I.%I DROP CONSTRAINT IF EXISTS %I;',
      r.schema_name,
      r.table_name,
      r.conname
    );

    EXECUTE format(
      'ALTER TABLE %I.%I ADD CONSTRAINT %I FOREIGN KEY (%s) REFERENCES public.app_users(id) %s;',
      r.schema_name,
      r.table_name,
      r.conname,
      v_col_list,
      v_on_delete
    );
  END LOOP;
END $$;

-- ----------------------------------------------------------------------------
-- 3. Session Token Extraction & Core Identity Helper: public.app_uid()
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.extract_manual_session_token()
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_catalog
AS $$
DECLARE
  v_headers_raw text;
  v_headers jsonb;
  v_client_info text;
  v_token text;
BEGIN
  v_headers_raw := current_setting('request.headers', true);
  IF v_headers_raw IS NULL OR trim(v_headers_raw) = '' THEN
    RETURN NULL;
  END IF;

  BEGIN
    v_headers := v_headers_raw::jsonb;
  EXCEPTION WHEN OTHERS THEN
    RETURN NULL;
  END;

  v_client_info := COALESCE(v_headers ->> 'x-client-info', '');
  v_token := substring(v_client_info FROM 'session=([A-Za-z0-9_-]{32,128})');
  RETURN NULLIF(trim(v_token), '');
END;
$$;

CREATE OR REPLACE FUNCTION public.app_uid()
RETURNS uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_catalog
AS $$
DECLARE
  v_token text;
  v_token_hash text;
  v_user_id uuid;
  v_fallback_uid uuid;
BEGIN
  v_token := public.extract_manual_session_token();
  IF v_token IS NOT NULL THEN
    v_token_hash := encode(digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

    SELECT s.user_id INTO v_user_id
    FROM public.manual_auth_sessions s
    JOIN public.app_users u ON u.id = s.user_id
    WHERE s.token_hash = v_token_hash
      AND s.revoked_at IS NULL
      AND s.expires_at > now()
      AND u.is_active = true
    LIMIT 1;

    RETURN v_user_id;
  END IF;

  -- Fallback strictly for direct database/JWT tooling contexts where auth.uid() may exist
  BEGIN
    v_fallback_uid := auth.uid();
  EXCEPTION WHEN OTHERS THEN
    v_fallback_uid := NULL;
  END;

  IF v_fallback_uid IS NOT NULL THEN
    SELECT u.id INTO v_user_id
    FROM public.app_users u
    WHERE u.id = v_fallback_uid
      AND u.is_active = true
    LIMIT 1;
    RETURN v_user_id;
  END IF;

  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.current_user_role()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
  SELECT COALESCE(
    (
      SELECT
        CASE
          WHEN lower(u.email) = 'karthikhruth@gmail.com' THEN 'super_admin'
          ELSE ur.role
        END
      FROM public.app_users u
      LEFT JOIN public.user_roles ur ON ur.user_id = u.id
      WHERE u.id = public.app_uid()
        AND u.is_active = true
        AND COALESCE(ur.is_active, true) = true
      LIMIT 1
    ),
    NULL
  );
$$;

CREATE OR REPLACE FUNCTION public.is_staff()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.user_roles ur
    JOIN public.app_users u ON u.id = ur.user_id
    WHERE ur.user_id = public.app_uid()
      AND u.is_active = true
      AND COALESCE(ur.is_active, true) = true
      AND ur.role IN ('super_admin', 'admin', 'teacher')
  );
$$;

CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.user_roles ur
    JOIN public.app_users u ON u.id = ur.user_id
    WHERE ur.user_id = public.app_uid()
      AND u.is_active = true
      AND COALESCE(ur.is_active, true) = true
      AND ur.role IN ('super_admin', 'admin')
  );
$$;

CREATE OR REPLACE FUNCTION public.is_super_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.user_roles ur
    JOIN public.app_users u ON u.id = ur.user_id
    WHERE ur.user_id = public.app_uid()
      AND u.is_active = true
      AND COALESCE(ur.is_active, true) = true
      AND (ur.role = 'super_admin' OR lower(u.email) = 'karthikhruth@gmail.com')
  );
$$;

CREATE OR REPLACE FUNCTION public.current_student_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
  SELECT s.id
  FROM public.students s
  WHERE s.user_id = public.app_uid()
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.is_approved_student()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.students s
    JOIN public.user_roles ur ON ur.user_id = s.user_id
    JOIN public.app_users u ON u.id = s.user_id
    WHERE s.user_id = public.app_uid()
      AND s.status = 'approved'
      AND ur.role = 'student'
      AND u.is_active = true
      AND COALESCE(ur.is_active, true) = true
  );
$$;

-- ----------------------------------------------------------------------------
-- 4. Private Session & Payload Helpers (Never directly callable via REST)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._issue_manual_session(
  p_user_id uuid,
  p_is_staff boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_catalog
AS $$
DECLARE
  v_raw_token text;
  v_token_hash text;
  v_expires_at timestamptz;
BEGIN
  v_raw_token := encode(gen_random_bytes(32), 'hex');
  v_token_hash := encode(digest(convert_to(v_raw_token, 'UTF8'), 'sha256'), 'hex');
  v_expires_at := now() + CASE WHEN COALESCE(p_is_staff, false) THEN interval '12 hours' ELSE interval '7 days' END;

  -- Prune expired or old sessions beyond latest 10 active sessions for the user
  DELETE FROM public.manual_auth_sessions
  WHERE user_id = p_user_id
    AND (
      expires_at <= now()
      OR revoked_at IS NOT NULL
      OR id NOT IN (
        SELECT s2.id
        FROM public.manual_auth_sessions s2
        WHERE s2.user_id = p_user_id
          AND s2.revoked_at IS NULL
          AND s2.expires_at > now()
        ORDER BY s2.created_at DESC
        LIMIT 9
      )
    );

  INSERT INTO public.manual_auth_sessions (user_id, token_hash, expires_at)
  VALUES (p_user_id, v_token_hash, v_expires_at);

  UPDATE public.app_users
  SET last_login_at = now()
  WHERE id = p_user_id;

  RETURN jsonb_build_object(
    'session_token', v_raw_token,
    'expires_at', v_expires_at
  );
END;
$$;

CREATE OR REPLACE FUNCTION public._build_manual_account_payload(
  p_user_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_user public.app_users%ROWTYPE;
  v_role_row public.user_roles%ROWTYPE;
  v_student jsonb;
  v_staff jsonb;
  v_effective_role text;
  v_is_active boolean;
BEGIN
  SELECT * INTO v_user FROM public.app_users WHERE id = p_user_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_role_row FROM public.user_roles WHERE user_id = p_user_id LIMIT 1;

  SELECT to_jsonb(s) INTO v_student
  FROM public.students s
  WHERE s.user_id = p_user_id
  LIMIT 1;

  SELECT to_jsonb(sp) INTO v_staff
  FROM public.staff_profiles sp
  WHERE sp.user_id = p_user_id
  LIMIT 1;

  IF lower(v_user.email) = 'karthikhruth@gmail.com' THEN
    v_effective_role := 'super_admin';
  ELSE
    v_effective_role := COALESCE(v_role_row.role, CASE WHEN v_staff IS NOT NULL THEN 'pending_staff' ELSE 'student' END);
  END IF;

  v_is_active := v_user.is_active AND COALESCE(v_role_row.is_active, true);

  RETURN jsonb_build_object(
    'user', jsonb_build_object(
      'id', v_user.id,
      'email', v_user.email,
      'account_type', v_user.account_type,
      'is_active', v_is_active,
      'created_at', v_user.created_at,
      'last_login_at', v_user.last_login_at
    ),
    'account', jsonb_build_object(
      'userId', v_user.id,
      'email', v_user.email,
      'role', v_effective_role,
      'isActive', v_is_active,
      'deactivationReason', COALESCE(
        v_role_row.deactivation_reason,
        v_student ->> 'status_reason',
        v_staff ->> 'status_reason'
      ),
      'deactivatedAt', v_role_row.deactivated_at,
      'student', v_student,
      'staffProfile', v_staff
    )
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 5. Manual Authentication & Registration RPCs (Zero Emails, Zero GoTrue)
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.check_registration_availability(text, text);
CREATE OR REPLACE FUNCTION public.check_registration_availability(
  p_roll_number text,
  p_email text
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_roll text := upper(trim(COALESCE(p_roll_number, '')));
  v_email text := lower(trim(COALESCE(p_email, '')));
  v_roll_exists boolean := false;
  v_email_exists boolean := false;
BEGIN
  IF v_roll <> '' THEN
    SELECT EXISTS (
      SELECT 1 FROM public.students WHERE upper(roll_number) = v_roll
    ) INTO v_roll_exists;
  END IF;

  IF v_email <> '' THEN
    SELECT (
      EXISTS (SELECT 1 FROM public.students WHERE lower(email) = v_email)
      OR EXISTS (SELECT 1 FROM public.staff_profiles WHERE lower(email) = v_email)
      OR EXISTS (SELECT 1 FROM public.app_users WHERE lower(email) = v_email)
    ) INTO v_email_exists;
  END IF;

  RETURN jsonb_build_object(
    'roll_available', NOT v_roll_exists,
    'email_available', NOT v_email_exists
  );
END;
$$;

DROP FUNCTION IF EXISTS public.check_staff_registration_availability(text, text);
CREATE OR REPLACE FUNCTION public.check_staff_registration_availability(
  p_staff_code text,
  p_email text
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_code text := upper(trim(COALESCE(p_staff_code, '')));
  v_email text := lower(trim(COALESCE(p_email, '')));
  v_code_exists boolean := false;
  v_email_exists boolean := false;
BEGIN
  IF v_code <> '' THEN
    SELECT EXISTS (
      SELECT 1 FROM public.staff_profiles WHERE upper(staff_code) = v_code
    ) INTO v_code_exists;
  END IF;

  IF v_email <> '' THEN
    SELECT (
      EXISTS (SELECT 1 FROM public.staff_profiles WHERE lower(email) = v_email)
      OR EXISTS (SELECT 1 FROM public.students WHERE lower(email) = v_email)
      OR EXISTS (SELECT 1 FROM public.app_users WHERE lower(email) = v_email)
    ) INTO v_email_exists;
  END IF;

  RETURN jsonb_build_object(
    'staff_code_available', NOT v_code_exists,
    'email_available', NOT v_email_exists
  );
END;
$$;

DROP FUNCTION IF EXISTS public.manual_register_student(text, text, text, text);
CREATE OR REPLACE FUNCTION public.manual_register_student(
  p_roll_number text,
  p_full_name text,
  p_email text,
  p_password text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_catalog
AS $$
DECLARE
  v_roll text := upper(trim(COALESCE(p_roll_number, '')));
  v_name text := trim(regexp_replace(COALESCE(p_full_name, ''), '\s+', ' ', 'g'));
  v_email text := lower(trim(COALESCE(p_email, '')));
  v_password text := COALESCE(p_password, '');
  v_user_id uuid;
  v_session jsonb;
  v_payload jsonb;
BEGIN
  IF char_length(v_roll) < 2 OR char_length(v_roll) > 30 OR v_roll !~ '^[A-Z0-9][A-Z0-9._/-]*$' THEN
    RAISE EXCEPTION 'Student Roll Number must be 2-30 valid characters (letters, numbers, -, _, /).';
  END IF;

  IF char_length(v_name) < 2 OR char_length(v_name) > 100 THEN
    RAISE EXCEPTION 'Student Full Name must be between 2 and 100 characters.';
  END IF;

  IF v_email = '' OR v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' THEN
    RAISE EXCEPTION 'Please enter a valid Email Address.';
  END IF;

  IF char_length(v_password) < 8 OR v_password !~ '[A-Z]' OR v_password !~ '[a-z]' OR v_password !~ '[0-9]' THEN
    RAISE EXCEPTION 'Password must be at least 8 characters and include uppercase, lowercase, and numeric characters.';
  END IF;

  IF EXISTS (SELECT 1 FROM public.students WHERE upper(roll_number) = v_roll) THEN
    RAISE EXCEPTION 'This Student Roll Number is already registered.';
  END IF;

  IF EXISTS (SELECT 1 FROM public.app_users WHERE lower(email) = v_email)
     OR EXISTS (SELECT 1 FROM public.students WHERE lower(email) = v_email)
     OR EXISTS (SELECT 1 FROM public.staff_profiles WHERE lower(email) = v_email) THEN
    RAISE EXCEPTION 'This Email Address is already registered.';
  END IF;

  INSERT INTO public.app_users (email, password_hash, account_type, is_active, last_login_at)
  VALUES (
    v_email,
    crypt(v_password, gen_salt('bf', 10)),
    'student',
    true,
    now()
  )
  RETURNING id INTO v_user_id;

  INSERT INTO public.user_roles (user_id, role, is_active, assigned_by)
  VALUES (v_user_id, 'student', true, v_user_id);

  INSERT INTO public.students (
    user_id,
    roll_number,
    full_name,
    email,
    status,
    status_reason,
    verified_at
  )
  VALUES (
    v_user_id,
    v_roll,
    v_name,
    v_email,
    'approved',
    'Instant portal access activated on manual PostgreSQL registration.',
    now()
  );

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
    'student',
    'manual_student_registered',
    'students',
    v_user_id,
    jsonb_build_object('roll_number', v_roll, 'email', v_email),
    'Direct manual PostgreSQL student account registration.'
  );

  v_session := public._issue_manual_session(v_user_id, false);
  v_payload := public._build_manual_account_payload(v_user_id);

  RETURN jsonb_build_object(
    'session_token', v_session ->> 'session_token',
    'expires_at', v_session -> 'expires_at',
    'user', v_payload -> 'user',
    'account', v_payload -> 'account'
  );
END;
$$;

DROP FUNCTION IF EXISTS public.manual_register_staff(text, text, text, text, text, text);
CREATE OR REPLACE FUNCTION public.manual_register_staff(
  p_staff_code text,
  p_full_name text,
  p_email text,
  p_department text DEFAULT NULL,
  p_requested_role text DEFAULT 'teacher',
  p_password text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_catalog
AS $$
DECLARE
  v_code text := upper(trim(COALESCE(p_staff_code, '')));
  v_name text := trim(regexp_replace(COALESCE(p_full_name, ''), '\s+', ' ', 'g'));
  v_email text := lower(trim(COALESCE(p_email, '')));
  v_department text := NULLIF(trim(COALESCE(p_department, '')), '');
  v_requested_role text := lower(trim(COALESCE(p_requested_role, 'teacher')));
  v_password text := COALESCE(p_password, '');
  v_user_id uuid;
  v_staff public.staff_profiles%ROWTYPE;
BEGIN
  IF char_length(v_code) < 2 OR char_length(v_code) > 30 OR v_code !~ '^[A-Z0-9][A-Z0-9._/-]*$' THEN
    RAISE EXCEPTION 'Faculty / Staff ID must be 2-30 valid characters (letters, numbers, -, _, /).';
  END IF;

  IF char_length(v_name) < 2 OR char_length(v_name) > 100 THEN
    RAISE EXCEPTION 'Full Name must be between 2 and 100 characters.';
  END IF;

  IF v_email = '' OR v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' THEN
    RAISE EXCEPTION 'Please enter a valid Email Address.';
  END IF;

  IF v_requested_role NOT IN ('teacher', 'admin') THEN
    v_requested_role := 'teacher';
  END IF;

  IF v_email = 'karthikhruth@gmail.com' THEN
    RAISE EXCEPTION 'Primary super administrator account is already provisioned. Sign in directly at /admin/login.';
  END IF;

  IF char_length(v_password) < 8 OR v_password !~ '[A-Z]' OR v_password !~ '[a-z]' OR v_password !~ '[0-9]' THEN
    RAISE EXCEPTION 'Password must be at least 8 characters and include uppercase, lowercase, and numeric characters.';
  END IF;

  IF EXISTS (SELECT 1 FROM public.staff_profiles WHERE upper(staff_code) = v_code) THEN
    RAISE EXCEPTION 'This Faculty / Staff ID is already registered.';
  END IF;

  IF EXISTS (SELECT 1 FROM public.app_users WHERE lower(email) = v_email)
     OR EXISTS (SELECT 1 FROM public.staff_profiles WHERE lower(email) = v_email)
     OR EXISTS (SELECT 1 FROM public.students WHERE lower(email) = v_email) THEN
    RAISE EXCEPTION 'This Email Address is already registered.';
  END IF;

  INSERT INTO public.app_users (email, password_hash, account_type, is_active)
  VALUES (
    v_email,
    crypt(v_password, gen_salt('bf', 10)),
    'staff',
    false
  )
  RETURNING id INTO v_user_id;

  INSERT INTO public.user_roles (
    user_id,
    role,
    is_active,
    deactivated_at,
    deactivation_reason,
    assigned_by
  )
  VALUES (
    v_user_id,
    'pending_staff',
    false,
    now(),
    'Awaiting Super Admin approval.',
    v_user_id
  );

  INSERT INTO public.staff_profiles (
    user_id,
    staff_code,
    full_name,
    email,
    department,
    requested_role,
    status,
    status_reason
  )
  VALUES (
    v_user_id,
    v_code,
    v_name,
    v_email,
    v_department,
    v_requested_role,
    'pending_approval',
    'Awaiting Super Admin verification.'
  )
  RETURNING * INTO v_staff;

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
    'pending_staff',
    'manual_staff_registered',
    'staff_profiles',
    v_staff.id,
    jsonb_build_object(
      'staff_code', v_code,
      'email', v_email,
      'requested_role', v_requested_role
    ),
    'Manual faculty/admin request queued for Super Admin approval.'
  );

  RETURN jsonb_build_object(
    'user_id', v_user_id,
    'staffSummary', jsonb_build_object(
      'staffCode', v_code,
      'fullName', v_name,
      'email', v_email,
      'department', COALESCE(v_department, ''),
      'requestedRole', v_requested_role,
      'status', 'pending_approval'
    )
  );
END;
$$;

DROP FUNCTION IF EXISTS public.manual_login_user(text, text, text);
CREATE OR REPLACE FUNCTION public.manual_login_user(
  p_identifier text,
  p_password text,
  p_portal text DEFAULT 'student'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_catalog
AS $$
DECLARE
  v_ident text := trim(COALESCE(p_identifier, ''));
  v_portal text := lower(trim(COALESCE(p_portal, 'student')));
  v_password text := COALESCE(p_password, '');
  v_user public.app_users%ROWTYPE;
  v_role text;
  v_ur public.user_roles%ROWTYPE;
  v_student public.students%ROWTYPE;
  v_staff public.staff_profiles%ROWTYPE;
  v_session jsonb;
  v_payload jsonb;
BEGIN
  IF v_ident = '' OR v_password = '' THEN
    RAISE EXCEPTION 'Login identifier and password are required.';
  END IF;

  IF v_portal NOT IN ('student', 'staff') THEN
    v_portal := 'student';
  END IF;

  IF v_portal = 'student' THEN
    SELECT u.* INTO v_user
    FROM public.app_users u
    WHERE lower(u.email) = lower(v_ident)
       OR u.id = (
         SELECT s.user_id
         FROM public.students s
         WHERE upper(s.roll_number) = upper(v_ident)
         LIMIT 1
       )
    LIMIT 1;
  ELSE
    SELECT u.* INTO v_user
    FROM public.app_users u
    WHERE lower(u.email) = lower(v_ident)
       OR u.id = (
         SELECT sp.user_id
         FROM public.staff_profiles sp
         WHERE upper(sp.staff_code) = upper(v_ident)
         LIMIT 1
       )
    LIMIT 1;
  END IF;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invalid credentials. Please check your login details and password.';
  END IF;

  IF v_user.password_hash IS NULL OR crypt(v_password, v_user.password_hash) <> v_user.password_hash THEN
    RAISE EXCEPTION 'Invalid credentials. Please check your login details and password.';
  END IF;

  SELECT * INTO v_ur FROM public.user_roles WHERE user_id = v_user.id LIMIT 1;
  SELECT * INTO v_student FROM public.students WHERE user_id = v_user.id LIMIT 1;
  SELECT * INTO v_staff FROM public.staff_profiles WHERE user_id = v_user.id LIMIT 1;

  IF lower(v_user.email) = 'karthikhruth@gmail.com' THEN
    v_role := 'super_admin';
  ELSE
    v_role := COALESCE(v_ur.role, CASE WHEN v_staff.id IS NOT NULL THEN 'pending_staff' ELSE 'student' END);
  END IF;

  IF v_portal = 'staff' THEN
    IF v_role = 'student' THEN
      RAISE EXCEPTION 'Student accounts cannot sign in to the Administrative Portal. Please use Student Login.';
    END IF;
    IF v_role = 'pending_staff' OR v_staff.status = 'pending_approval' THEN
      RAISE EXCEPTION 'Your faculty/administrator request is awaiting Super Admin approval before you can access /admin.';
    END IF;
    IF v_staff.status = 'rejected' THEN
      RAISE EXCEPTION 'Your staff registration request was rejected (%).', COALESCE(NULLIF(v_staff.status_reason, ''), 'Contact Super Admin');
    END IF;
    IF v_staff.status = 'suspended' OR v_user.is_active = false OR COALESCE(v_ur.is_active, true) = false THEN
      RAISE EXCEPTION 'Your staff account has been deactivated (%).', COALESCE(NULLIF(COALESCE(v_ur.deactivation_reason, v_staff.status_reason), ''), 'Contact Super Admin');
    END IF;
    IF v_role NOT IN ('super_admin', 'admin', 'teacher') THEN
      RAISE EXCEPTION 'Access denied: this account does not hold administrator or teacher permissions.';
    END IF;
  ELSE
    IF v_role IN ('super_admin', 'admin', 'teacher', 'pending_staff') THEN
      RAISE EXCEPTION 'Administrator and faculty accounts must sign in through the Admin / Staff Login portal.';
    END IF;
    IF v_user.is_active = false OR COALESCE(v_ur.is_active, true) = false THEN
      RAISE EXCEPTION 'Your account has been deactivated (%). Contact the Exam Administrator.', COALESCE(NULLIF(COALESCE(v_ur.deactivation_reason, v_student.status_reason), ''), 'Access revoked');
    END IF;
    IF v_student.id IS NOT NULL AND v_student.status = 'suspended' THEN
      RAISE EXCEPTION 'Your student account is suspended (%). Contact an administrator.', COALESCE(NULLIF(v_student.status_reason, ''), 'Account suspended');
    END IF;
    IF v_student.id IS NOT NULL AND v_student.status = 'rejected' THEN
      RAISE EXCEPTION 'Your student registration was rejected (%).', COALESCE(NULLIF(v_student.status_reason, ''), 'Contact administrator');
    END IF;
  END IF;

  v_session := public._issue_manual_session(v_user.id, v_portal = 'staff');
  v_payload := public._build_manual_account_payload(v_user.id);

  RETURN jsonb_build_object(
    'session_token', v_session ->> 'session_token',
    'expires_at', v_session -> 'expires_at',
    'user', v_payload -> 'user',
    'account', v_payload -> 'account'
  );
END;
$$;

DROP FUNCTION IF EXISTS public.manual_verify_session_token(text);
CREATE OR REPLACE FUNCTION public.manual_verify_session_token(
  p_session_token text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_catalog
AS $$
DECLARE
  v_token text := COALESCE(NULLIF(trim(COALESCE(p_session_token, '')), ''), public.extract_manual_session_token());
  v_token_hash text;
  v_session public.manual_auth_sessions%ROWTYPE;
  v_payload jsonb;
  v_is_active boolean;
BEGIN
  IF v_token IS NULL THEN
    RETURN jsonb_build_object('valid', false, 'reason', 'No active session token supplied.');
  END IF;

  v_token_hash := encode(digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

  SELECT s.* INTO v_session
  FROM public.manual_auth_sessions s
  WHERE s.token_hash = v_token_hash
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('valid', false, 'reason', 'Session not found.');
  END IF;

  IF v_session.revoked_at IS NOT NULL THEN
    RETURN jsonb_build_object('valid', false, 'reason', 'Session has been revoked.');
  END IF;

  IF v_session.expires_at <= now() THEN
    RETURN jsonb_build_object('valid', false, 'reason', 'Session expired. Please sign in again.');
  END IF;

  v_payload := public._build_manual_account_payload(v_session.user_id);
  IF v_payload IS NULL THEN
    RETURN jsonb_build_object('valid', false, 'reason', 'Account no longer exists.');
  END IF;

  v_is_active := COALESCE((v_payload -> 'account' ->> 'isActive')::boolean, false);
  IF NOT v_is_active THEN
    RETURN jsonb_build_object(
      'valid', false,
      'reason', COALESCE(v_payload -> 'account' ->> 'deactivationReason', 'Account deactivated by administrator.')
    );
  END IF;

  IF v_session.last_seen_at < now() - interval '60 seconds' THEN
    UPDATE public.manual_auth_sessions
    SET last_seen_at = now()
    WHERE id = v_session.id;
  END IF;

  RETURN jsonb_build_object(
    'valid', true,
    'expires_at', v_session.expires_at,
    'user', v_payload -> 'user',
    'account', v_payload -> 'account'
  );
END;
$$;

DROP FUNCTION IF EXISTS public.manual_logout_session(text, boolean);
CREATE OR REPLACE FUNCTION public.manual_logout_session(
  p_session_token text DEFAULT NULL,
  p_all_sessions boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_catalog
AS $$
DECLARE
  v_token text := COALESCE(NULLIF(trim(COALESCE(p_session_token, '')), ''), public.extract_manual_session_token());
  v_token_hash text;
  v_uid uuid := public.app_uid();
  v_revoked_count integer := 0;
BEGIN
  IF p_all_sessions AND v_uid IS NOT NULL THEN
    UPDATE public.manual_auth_sessions
    SET revoked_at = now()
    WHERE user_id = v_uid
      AND revoked_at IS NULL;
    GET DIAGNOSTICS v_revoked_count = ROW_COUNT;
    RETURN jsonb_build_object('revoked', true, 'count', v_revoked_count);
  END IF;

  IF v_token IS NOT NULL THEN
    v_token_hash := encode(digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');
    UPDATE public.manual_auth_sessions
    SET revoked_at = now()
    WHERE token_hash = v_token_hash
      AND revoked_at IS NULL;
    GET DIAGNOSTICS v_revoked_count = ROW_COUNT;
  END IF;

  RETURN jsonb_build_object('revoked', true, 'count', v_revoked_count);
END;
$$;

DROP FUNCTION IF EXISTS public.manual_change_my_password(text, text);
CREATE OR REPLACE FUNCTION public.manual_change_my_password(
  p_current_password text,
  p_new_password text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_catalog
AS $$
DECLARE
  v_uid uuid := public.app_uid();
  v_user public.app_users%ROWTYPE;
  v_cur_token text := public.extract_manual_session_token();
  v_cur_hash text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: please sign in to change your password.';
  END IF;

  SELECT * INTO v_user FROM public.app_users WHERE id = v_uid;
  IF NOT FOUND OR NOT v_user.is_active THEN
    RAISE EXCEPTION 'Account is not active.';
  END IF;

  IF COALESCE(p_current_password, '') = ''
     OR crypt(p_current_password, v_user.password_hash) <> v_user.password_hash THEN
    RAISE EXCEPTION 'Current password is incorrect.';
  END IF;

  IF char_length(COALESCE(p_new_password, '')) < 8
     OR p_new_password !~ '[A-Z]'
     OR p_new_password !~ '[a-z]'
     OR p_new_password !~ '[0-9]' THEN
    RAISE EXCEPTION 'New password must be at least 8 characters and include uppercase, lowercase, and numeric characters.';
  END IF;

  UPDATE public.app_users
  SET password_hash = crypt(p_new_password, gen_salt('bf', 10))
  WHERE id = v_uid;

  IF v_cur_token IS NOT NULL THEN
    v_cur_hash := encode(digest(convert_to(v_cur_token, 'UTF8'), 'sha256'), 'hex');
    UPDATE public.manual_auth_sessions
    SET revoked_at = now()
    WHERE user_id = v_uid
      AND token_hash <> v_cur_hash
      AND revoked_at IS NULL;
  END IF;

  INSERT INTO public.audit_logs (
    actor_user_id,
    actor_role,
    action,
    target_table,
    target_id,
    reason
  )
  VALUES (
    v_uid,
    public.current_user_role(),
    'manual_password_changed',
    'app_users',
    v_uid,
    'User updated password via authenticated manual password change.'
  );

  RETURN jsonb_build_object('updated', true);
END;
$$;

DROP FUNCTION IF EXISTS public.manual_admin_reset_password(uuid, text, text);
CREATE OR REPLACE FUNCTION public.manual_admin_reset_password(
  p_target_user_id uuid,
  p_new_password text,
  p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_catalog
AS $$
DECLARE
  v_actor uuid := public.app_uid();
  v_target public.app_users%ROWTYPE;
  v_target_role text;
  v_clean_reason text := NULLIF(trim(COALESCE(p_reason, '')), '');
  v_revoked integer := 0;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Unauthorized: administrator privileges required.';
  END IF;

  IF p_target_user_id IS NULL THEN
    RAISE EXCEPTION 'Target user ID is required.';
  END IF;

  SELECT * INTO v_target FROM public.app_users WHERE id = p_target_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target user account not found.';
  END IF;

  SELECT ur.role INTO v_target_role
  FROM public.user_roles ur
  WHERE ur.user_id = p_target_user_id
  LIMIT 1;

  IF (lower(v_target.email) = 'karthikhruth@gmail.com' OR v_target_role = 'super_admin')
     AND NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Protected account: only the primary Super Admin may reset a Super Admin password.';
  END IF;

  IF char_length(COALESCE(p_new_password, '')) < 8
     OR p_new_password !~ '[A-Z]'
     OR p_new_password !~ '[a-z]'
     OR p_new_password !~ '[0-9]' THEN
    RAISE EXCEPTION 'New password must be at least 8 characters and include uppercase, lowercase, and numeric characters.';
  END IF;

  UPDATE public.app_users
  SET password_hash = crypt(p_new_password, gen_salt('bf', 10))
  WHERE id = p_target_user_id;

  UPDATE public.manual_auth_sessions
  SET revoked_at = now()
  WHERE user_id = p_target_user_id
    AND revoked_at IS NULL;
  GET DIAGNOSTICS v_revoked = ROW_COUNT;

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
    v_actor,
    public.current_user_role(),
    'admin_reset_user_password',
    'app_users',
    p_target_user_id,
    jsonb_build_object('target_email', v_target.email, 'sessions_revoked', v_revoked),
    COALESCE(v_clean_reason, 'Manual administrator password reset.')
  );

  RETURN jsonb_build_object(
    'updated', true,
    'target_user_id', p_target_user_id,
    'sessions_revoked', v_revoked
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 6. Rewrite Existing Functions Referencing auth.users -> public.app_users
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_my_account_security_state()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_uid uuid := public.app_uid();
  v_user public.app_users%ROWTYPE;
  v_role public.user_roles%ROWTYPE;
  v_student public.students%ROWTYPE;
  v_staff public.staff_profiles%ROWTYPE;
  v_effective_role text;
  v_is_active boolean;
  v_reason text;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('exists', false, 'is_active', false);
  END IF;

  SELECT * INTO v_user FROM public.app_users WHERE id = v_uid;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('exists', false, 'is_active', false);
  END IF;

  SELECT * INTO v_role FROM public.user_roles WHERE user_id = v_uid LIMIT 1;
  SELECT * INTO v_student FROM public.students WHERE user_id = v_uid LIMIT 1;
  SELECT * INTO v_staff FROM public.staff_profiles WHERE user_id = v_uid LIMIT 1;

  IF lower(v_user.email) = 'karthikhruth@gmail.com' THEN
    v_effective_role := 'super_admin';
  ELSE
    v_effective_role := COALESCE(v_role.role, CASE WHEN v_staff.id IS NOT NULL THEN 'pending_staff' ELSE 'student' END);
  END IF;

  v_is_active := v_user.is_active AND COALESCE(v_role.is_active, true);
  v_reason := COALESCE(v_role.deactivation_reason, v_student.status_reason, v_staff.status_reason);

  RETURN jsonb_build_object(
    'exists', true,
    'user_id', v_uid,
    'email', v_user.email,
    'role', v_effective_role,
    'is_active', v_is_active,
    'reason', v_reason,
    'deactivation_reason', v_reason,
    'deactivated_at', v_role.deactivated_at,
    'student_status', v_student.status,
    'staff_status', v_staff.status
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.assign_staff_role(
  p_email text,
  p_role text DEFAULT 'admin'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_clean_email text := lower(trim(COALESCE(p_email, '')));
  v_clean_role text := lower(trim(COALESCE(p_role, 'admin')));
  v_user_id uuid;
BEGIN
  IF v_clean_role NOT IN ('admin', 'teacher', 'super_admin') THEN
    RAISE EXCEPTION 'Invalid staff role: %. Allowed roles are super_admin, admin, or teacher.', p_role;
  END IF;

  SELECT id INTO v_user_id
  FROM public.app_users
  WHERE lower(email) = v_clean_email
  LIMIT 1;

  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'No user exists in public.app_users with email %.', v_clean_email;
  END IF;

  UPDATE public.app_users
  SET account_type = 'staff', is_active = true
  WHERE id = v_user_id;

  INSERT INTO public.user_roles (user_id, role, is_active, assigned_by)
  VALUES (v_user_id, v_clean_role, true, v_user_id)
  ON CONFLICT (user_id) DO UPDATE SET
    role = EXCLUDED.role,
    is_active = true,
    deactivated_at = NULL,
    deactivated_by = NULL,
    deactivation_reason = NULL;

  RETURN jsonb_build_object(
    'user_id', v_user_id,
    'email', v_clean_email,
    'role', v_clean_role
  );
END;
$$;

DROP FUNCTION IF EXISTS public.super_admin_list_staff();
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
SET search_path = public, pg_catalog
AS $$
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Unauthorized: Super Admin privileges required.';
  END IF;

  RETURN QUERY
  SELECT
    ur.user_id,
    u.email,
    CASE WHEN lower(u.email) = 'karthikhruth@gmail.com' THEN 'super_admin' ELSE ur.role END AS role,
    ur.created_at,
    ur.updated_at
  FROM public.user_roles ur
  JOIN public.app_users u ON u.id = ur.user_id
  WHERE ur.role IN ('super_admin', 'admin', 'teacher')
     OR lower(u.email) = 'karthikhruth@gmail.com'
  ORDER BY
    CASE
      WHEN lower(u.email) = 'karthikhruth@gmail.com' OR ur.role = 'super_admin' THEN 0
      WHEN ur.role = 'admin' THEN 1
      ELSE 2
    END,
    u.email ASC;
END;
$$;

CREATE OR REPLACE FUNCTION public.super_admin_set_staff_role(
  p_email text,
  p_role text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_clean_email text := lower(trim(COALESCE(p_email, '')));
  v_clean_role text := lower(trim(COALESCE(p_role, '')));
  v_target_user_id uuid;
  v_actor_id uuid := public.app_uid();
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Unauthorized: Super Admin access required.';
  END IF;

  IF v_clean_role NOT IN ('admin', 'teacher', 'student') THEN
    RAISE EXCEPTION 'Invalid target role %. Allowed: admin, teacher, student.', v_clean_role;
  END IF;

  IF v_clean_email = 'karthikhruth@gmail.com' THEN
    RAISE EXCEPTION 'Protected account: primary Super Admin role cannot be modified.';
  END IF;

  SELECT id INTO v_target_user_id
  FROM public.app_users
  WHERE lower(email) = v_clean_email
  LIMIT 1;

  IF v_target_user_id IS NULL THEN
    RAISE EXCEPTION 'No account found with email %.', v_clean_email;
  END IF;

  IF v_target_user_id = v_actor_id THEN
    RAISE EXCEPTION 'You cannot change your own administrative role.';
  END IF;

  UPDATE public.app_users
  SET
    account_type = CASE WHEN v_clean_role = 'student' THEN 'student' ELSE 'staff' END,
    is_active = true
  WHERE id = v_target_user_id;

  INSERT INTO public.user_roles (user_id, role, is_active, assigned_by)
  VALUES (v_target_user_id, v_clean_role, true, v_actor_id)
  ON CONFLICT (user_id) DO UPDATE SET
    role = EXCLUDED.role,
    is_active = true,
    assigned_by = v_actor_id,
    deactivated_at = NULL,
    deactivated_by = NULL,
    deactivation_reason = NULL;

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
    v_actor_id,
    'super_admin',
    'super_admin_set_staff_role',
    'user_roles',
    v_target_user_id,
    jsonb_build_object('email', v_clean_email, 'role', v_clean_role),
    'Staff role updated by Super Admin.'
  );

  RETURN jsonb_build_object('user_id', v_target_user_id, 'email', v_clean_email, 'role', v_clean_role);
END;
$$;

DROP FUNCTION IF EXISTS public.admin_update_student_status(uuid, text, text);
CREATE OR REPLACE FUNCTION public.admin_update_student_status(
  p_student_id uuid,
  p_new_status text,
  p_reason text DEFAULT NULL
)
RETURNS public.students
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_actor uuid := public.app_uid();
  v_clean_status text := lower(trim(COALESCE(p_new_status, '')));
  v_clean_reason text := NULLIF(trim(COALESCE(p_reason, '')), '');
  v_existing public.students%ROWTYPE;
  v_updated public.students%ROWTYPE;
BEGIN
  IF NOT public.is_staff() THEN
    RAISE EXCEPTION 'Unauthorized: staff verification permission required.';
  END IF;

  IF v_clean_status NOT IN ('pending_approval', 'approved', 'rejected', 'suspended') THEN
    RAISE EXCEPTION 'Invalid student status: %.', p_new_status;
  END IF;

  SELECT * INTO v_existing FROM public.students WHERE id = p_student_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Student record not found.';
  END IF;

  UPDATE public.students
  SET
    status = v_clean_status,
    status_reason = COALESCE(v_clean_reason, status_reason),
    verified_by = v_actor,
    verified_at = now()
  WHERE id = p_student_id
  RETURNING * INTO v_updated;

  IF v_clean_status IN ('suspended', 'rejected') THEN
    UPDATE public.app_users SET is_active = false WHERE id = v_existing.user_id;
    UPDATE public.user_roles
    SET
      is_active = false,
      deactivated_at = now(),
      deactivated_by = v_actor,
      deactivation_reason = COALESCE(v_clean_reason, 'Student status updated to ' || v_clean_status)
    WHERE user_id = v_existing.user_id;

    UPDATE public.manual_auth_sessions
    SET revoked_at = now()
    WHERE user_id = v_existing.user_id AND revoked_at IS NULL;
  ELSIF v_clean_status = 'approved' THEN
    UPDATE public.app_users SET is_active = true WHERE id = v_existing.user_id;
    UPDATE public.user_roles
    SET
      is_active = true,
      deactivated_at = NULL,
      deactivated_by = NULL,
      deactivation_reason = NULL
    WHERE user_id = v_existing.user_id;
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
    v_actor,
    public.current_user_role(),
    'admin_update_student_status',
    'students',
    p_student_id,
    jsonb_build_object('status', v_existing.status),
    jsonb_build_object('status', v_updated.status),
    COALESCE(v_clean_reason, 'Student verification status updated.')
  );

  RETURN v_updated;
END;
$$;

DROP FUNCTION IF EXISTS public.super_admin_review_staff_request(uuid, text, text, text);
CREATE OR REPLACE FUNCTION public.super_admin_review_staff_request(
  p_staff_id uuid,
  p_new_status text,
  p_assigned_role text DEFAULT 'teacher',
  p_reason text DEFAULT NULL
)
RETURNS public.staff_profiles
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_actor uuid := public.app_uid();
  v_clean_status text := lower(trim(COALESCE(p_new_status, '')));
  v_clean_role text := lower(trim(COALESCE(p_assigned_role, 'teacher')));
  v_clean_reason text := NULLIF(trim(COALESCE(p_reason, '')), '');
  v_existing public.staff_profiles%ROWTYPE;
  v_updated public.staff_profiles%ROWTYPE;
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Unauthorized: Super Admin privileges required.';
  END IF;

  IF v_clean_status NOT IN ('pending_approval', 'approved', 'rejected', 'suspended') THEN
    RAISE EXCEPTION 'Invalid staff approval status: %.', p_new_status;
  END IF;

  IF v_clean_role NOT IN ('teacher', 'admin') THEN
    RAISE EXCEPTION 'Invalid staff role: %. Allowed roles are teacher or admin.', p_assigned_role;
  END IF;

  SELECT * INTO v_existing FROM public.staff_profiles WHERE id = p_staff_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Staff registration request not found.';
  END IF;

  IF v_existing.user_id = v_actor THEN
    RAISE EXCEPTION 'You cannot change your own staff approval status.';
  END IF;

  UPDATE public.staff_profiles
  SET
    status = v_clean_status,
    assigned_role = CASE WHEN v_clean_status = 'approved' THEN v_clean_role ELSE NULL END,
    status_reason = COALESCE(v_clean_reason, status_reason),
    reviewed_by = v_actor,
    reviewed_at = now()
  WHERE id = p_staff_id
  RETURNING * INTO v_updated;

  IF v_clean_status = 'approved' THEN
    UPDATE public.app_users
    SET account_type = 'staff', is_active = true
    WHERE id = v_existing.user_id;

    INSERT INTO public.user_roles (
      user_id,
      role,
      is_active,
      deactivated_at,
      deactivated_by,
      deactivation_reason,
      assigned_by
    )
    VALUES (v_existing.user_id, v_clean_role, true, NULL, NULL, NULL, v_actor)
    ON CONFLICT (user_id) DO UPDATE SET
      role = EXCLUDED.role,
      is_active = true,
      deactivated_at = NULL,
      deactivated_by = NULL,
      deactivation_reason = NULL,
      assigned_by = v_actor;
  ELSE
    UPDATE public.app_users SET is_active = false WHERE id = v_existing.user_id;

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
      v_existing.user_id,
      'pending_staff',
      false,
      now(),
      v_actor,
      COALESCE(v_clean_reason, 'Staff account ' || v_clean_status),
      v_actor
    )
    ON CONFLICT (user_id) DO UPDATE SET
      role = 'pending_staff',
      is_active = false,
      deactivated_at = now(),
      deactivated_by = v_actor,
      deactivation_reason = COALESCE(v_clean_reason, 'Staff account ' || v_clean_status),
      assigned_by = v_actor;

    UPDATE public.manual_auth_sessions
    SET revoked_at = now()
    WHERE user_id = v_existing.user_id AND revoked_at IS NULL;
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
    v_actor,
    'super_admin',
    'super_admin_review_staff_request',
    'staff_profiles',
    p_staff_id,
    jsonb_build_object('status', v_existing.status, 'assigned_role', v_existing.assigned_role),
    jsonb_build_object('status', v_updated.status, 'assigned_role', v_updated.assigned_role),
    COALESCE(v_clean_reason, 'Staff registration reviewed by Super Admin.')
  );

  RETURN v_updated;
END;
$$;

DROP FUNCTION IF EXISTS public.admin_get_exam_results(uuid);
CREATE OR REPLACE FUNCTION public.admin_get_exam_results(
  p_exam_schedule_id uuid
)
RETURNS TABLE (
  assignment_id uuid,
  student_id uuid,
  roll_number text,
  full_name text,
  email text,
  quiz_set_title text,
  attempt_id uuid,
  attempt_number integer,
  attempt_status text,
  exam_result_id uuid,
  total_questions integer,
  correct_count integer,
  incorrect_count integer,
  unanswered_count integer,
  marks_obtained numeric,
  total_marks numeric,
  percentage numeric,
  result_status text,
  submitted_at timestamptz,
  evaluated_at timestamptz,
  verified_at timestamptz,
  verified_by_email text,
  published_at timestamptz,
  published_by_email text,
  correction_notes text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
BEGIN
  IF NOT public.is_staff() THEN
    RAISE EXCEPTION 'Unauthorized: staff access required.';
  END IF;

  PERFORM public.admin_close_expired_attempts(p_exam_schedule_id);
  PERFORM public.admin_evaluate_submitted_attempts(p_exam_schedule_id);

  RETURN QUERY
  SELECT
    sa.id AS assignment_id,
    s.id AS student_id,
    s.roll_number,
    s.full_name,
    s.email,
    qs.title AS quiz_set_title,
    latest_attempt.id AS attempt_id,
    latest_attempt.attempt_number,
    COALESCE(latest_attempt.status, 'not_started') AS attempt_status,
    er.id AS exam_result_id,
    er.total_questions,
    er.correct_count,
    er.incorrect_count,
    er.unanswered_count,
    er.marks_obtained,
    er.total_marks,
    er.percentage,
    CASE
      WHEN er.id IS NOT NULL THEN er.result_status
      WHEN latest_attempt.status IN ('submitted', 'auto_submitted') THEN 'submitted'
      ELSE 'not_submitted'
    END AS result_status,
    COALESCE(er.submitted_at, latest_attempt.submitted_at) AS submitted_at,
    er.evaluated_at,
    er.verified_at,
    vu.email::text AS verified_by_email,
    er.published_at,
    pu.email::text AS published_by_email,
    er.correction_notes
  FROM public.student_assignments sa
  JOIN public.students s ON s.id = sa.student_id
  JOIN public.quiz_sets qs ON qs.id = sa.quiz_set_id
  LEFT JOIN LATERAL (
    SELECT qa.*
    FROM public.quiz_attempts qa
    WHERE qa.assignment_id = sa.id
    ORDER BY qa.attempt_number DESC
    LIMIT 1
  ) latest_attempt ON true
  LEFT JOIN public.exam_results er ON er.attempt_id = latest_attempt.id
  LEFT JOIN public.app_users vu ON vu.id = er.verified_by
  LEFT JOIN public.app_users pu ON pu.id = er.published_by
  WHERE sa.exam_schedule_id = p_exam_schedule_id
  ORDER BY s.roll_number ASC;
END;
$$;

DROP FUNCTION IF EXISTS public.admin_list_all_users(text, text, text);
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
  role text,
  account_type text,
  account_status text,
  is_active boolean,
  is_primary_admin boolean,
  is_self boolean,
  created_at timestamptz,
  email_confirmed_at timestamptz,
  last_sign_in_at timestamptz,
  status_reason text,
  deactivated_at timestamptz,
  exam_attempts_count bigint,
  published_results_count bigint
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_actor uuid := public.app_uid();
  v_clean_search text := NULLIF(lower(trim(COALESCE(p_search, ''))), '');
  v_role_filter text := lower(trim(COALESCE(p_role_filter, 'all')));
  v_status_filter text := lower(trim(COALESCE(p_status_filter, 'all')));
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Unauthorized: exclusive administrator access required.';
  END IF;

  RETURN QUERY
  WITH base_users AS (
    SELECT
      u.id AS user_id,
      u.email::text AS email,
      COALESCE(s.full_name, sp.full_name, split_part(u.email, '@', 1))::text AS full_name,
      COALESCE(s.roll_number, sp.staff_code, '')::text AS identifier,
      CASE
        WHEN lower(u.email) = 'karthikhruth@gmail.com' THEN 'super_admin'
        ELSE COALESCE(ur.role, CASE WHEN sp.id IS NOT NULL THEN 'pending_staff' ELSE 'student' END)
      END AS role,
      u.account_type,
      (
        u.is_active
        AND COALESCE(ur.is_active, true)
        AND COALESCE(s.status, 'approved') NOT IN ('suspended', 'rejected', 'pending_approval')
        AND COALESCE(sp.status, 'approved') NOT IN ('suspended', 'rejected', 'pending_approval')
      ) AS is_active,
      CASE
        WHEN sp.status = 'pending_approval' OR ur.role = 'pending_staff' THEN 'pending_approval'
        WHEN s.status = 'suspended' OR sp.status = 'suspended' THEN 'suspended'
        WHEN s.status = 'rejected' OR sp.status = 'rejected' THEN 'rejected'
        WHEN NOT (u.is_active AND COALESCE(ur.is_active, true)) THEN 'deactivated'
        ELSE 'active'
      END AS account_status,
      (lower(u.email) = 'karthikhruth@gmail.com') AS is_primary_admin,
      (u.id = v_actor) AS is_self,
      u.created_at,
      u.created_at AS email_confirmed_at,
      u.last_login_at AS last_sign_in_at,
      COALESCE(ur.deactivation_reason, s.status_reason, sp.status_reason) AS status_reason,
      ur.deactivated_at,
      COALESCE((
        SELECT count(*)
        FROM public.quiz_attempts qa
        WHERE qa.student_id = s.id
      ), 0)::bigint AS exam_attempts_count,
      COALESCE((
        SELECT count(*)
        FROM public.exam_results er
        WHERE er.student_id = s.id
          AND er.result_status = 'published'
      ), 0)::bigint AS published_results_count
    FROM public.app_users u
    LEFT JOIN public.user_roles ur ON ur.user_id = u.id
    LEFT JOIN public.students s ON s.user_id = u.id
    LEFT JOIN public.staff_profiles sp ON sp.user_id = u.id
  )
  SELECT *
  FROM base_users b
  WHERE (
    v_clean_search IS NULL
    OR lower(b.email) LIKE '%' || v_clean_search || '%'
    OR lower(b.full_name) LIKE '%' || v_clean_search || '%'
    OR lower(b.identifier) LIKE '%' || v_clean_search || '%'
  )
  AND (
    v_role_filter = 'all'
    OR b.role = v_role_filter
  )
  AND (
    v_status_filter = 'all'
    OR b.account_status = v_status_filter
  )
  ORDER BY b.created_at DESC, b.email ASC;
END;
$$;

DROP FUNCTION IF EXISTS public.admin_get_user_activity(uuid);
CREATE OR REPLACE FUNCTION public.admin_get_user_activity(
  p_target_user_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_user_email text;
  v_student_id uuid;
  v_audit_logs jsonb := '[]'::jsonb;
  v_security_events jsonb := '[]'::jsonb;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Unauthorized: administrator privileges required.';
  END IF;

  SELECT u.email INTO v_user_email FROM public.app_users u WHERE u.id = p_target_user_id;
  IF v_user_email IS NULL THEN
    RAISE EXCEPTION 'User account not found.';
  END IF;

  SELECT id INTO v_student_id FROM public.students WHERE user_id = p_target_user_id LIMIT 1;

  SELECT COALESCE(jsonb_agg(row_to_json(a)), '[]'::jsonb)
  INTO v_audit_logs
  FROM (
    SELECT id, action, target_table, actor_role, reason, created_at
    FROM public.audit_logs
    WHERE target_id = p_target_user_id
       OR actor_user_id = p_target_user_id
       OR (v_student_id IS NOT NULL AND target_id = v_student_id)
    ORDER BY created_at DESC
    LIMIT 40
  ) a;

  IF v_student_id IS NOT NULL AND to_regclass('public.exam_security_events') IS NOT NULL THEN
    SELECT COALESCE(jsonb_agg(row_to_json(e)), '[]'::jsonb)
    INTO v_security_events
    FROM (
      SELECT id, event_type, warning_number, occurred_at
      FROM public.exam_security_events
      WHERE student_id = v_student_id
      ORDER BY occurred_at DESC
      LIMIT 30
    ) e;
  END IF;

  RETURN jsonb_build_object(
    'user_id', p_target_user_id,
    'email', v_user_email,
    'audit_logs', v_audit_logs,
    'security_events', v_security_events
  );
END;
$$;

DROP FUNCTION IF EXISTS public.admin_set_user_active_state(uuid, boolean, text);
CREATE OR REPLACE FUNCTION public.admin_set_user_active_state(
  p_target_user_id uuid,
  p_is_active boolean,
  p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_actor uuid := public.app_uid();
  v_target public.app_users%ROWTYPE;
  v_target_role text;
  v_clean_reason text := NULLIF(trim(COALESCE(p_reason, '')), '');
  v_revoked_sessions integer := 0;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Unauthorized: exclusive administrator privileges required.';
  END IF;

  IF p_target_user_id = v_actor THEN
    RAISE EXCEPTION 'You cannot deactivate or modify the status of your own active administrator account.';
  END IF;

  SELECT * INTO v_target FROM public.app_users WHERE id = p_target_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target user account not found.';
  END IF;

  IF lower(v_target.email) = 'karthikhruth@gmail.com' THEN
    RAISE EXCEPTION 'Protected account: primary Super Admin cannot be deactivated.';
  END IF;

  SELECT role INTO v_target_role FROM public.user_roles WHERE user_id = p_target_user_id LIMIT 1;
  IF v_target_role IN ('super_admin', 'admin', 'teacher', 'pending_staff') AND NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Security policy: only the Super Admin may activate or deactivate administrative/faculty accounts.';
  END IF;

  IF NOT p_is_active AND v_clean_reason IS NULL THEN
    RAISE EXCEPTION 'A deactivation reason is required.';
  END IF;

  UPDATE public.app_users
  SET
    is_active = p_is_active
  WHERE id = p_target_user_id;

  IF EXISTS (SELECT 1 FROM public.staff_profiles WHERE user_id = p_target_user_id) THEN
    IF p_is_active THEN
      UPDATE public.staff_profiles
      SET
        status = 'approved',
        assigned_role = COALESCE(assigned_role, requested_role, 'teacher'),
        status_reason = COALESCE(v_clean_reason, 'Restored by administrator'),
        reviewed_by = v_actor,
        reviewed_at = now()
      WHERE user_id = p_target_user_id;
    ELSE
      UPDATE public.staff_profiles
      SET
        status = 'suspended',
        status_reason = v_clean_reason,
        reviewed_by = v_actor,
        reviewed_at = now()
      WHERE user_id = p_target_user_id;
    END IF;
  END IF;

  IF EXISTS (SELECT 1 FROM public.students WHERE user_id = p_target_user_id) THEN
    UPDATE public.students
    SET
      status = CASE WHEN p_is_active THEN 'approved' ELSE 'suspended' END,
      status_reason = COALESCE(v_clean_reason, CASE WHEN p_is_active THEN 'Reactivated by administrator' ELSE 'Deactivated by administrator' END),
      verified_by = v_actor,
      verified_at = now()
    WHERE user_id = p_target_user_id;
  END IF;

  UPDATE public.user_roles
  SET
    role = CASE
      WHEN p_is_active AND role = 'pending_staff' THEN COALESCE((SELECT sp.requested_role FROM public.staff_profiles sp WHERE sp.user_id = p_target_user_id LIMIT 1), 'teacher')
      ELSE role
    END,
    is_active = p_is_active,
    deactivated_at = CASE WHEN p_is_active THEN NULL ELSE now() END,
    deactivated_by = CASE WHEN p_is_active THEN NULL ELSE v_actor END,
    deactivation_reason = CASE WHEN p_is_active THEN NULL ELSE v_clean_reason END,
    assigned_by = v_actor
  WHERE user_id = p_target_user_id;

  IF NOT p_is_active THEN
    UPDATE public.manual_auth_sessions
    SET revoked_at = now()
    WHERE user_id = p_target_user_id AND revoked_at IS NULL;
    GET DIAGNOSTICS v_revoked_sessions = ROW_COUNT;
  END IF;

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
    v_actor,
    public.current_user_role(),
    CASE WHEN p_is_active THEN 'admin_activate_user' ELSE 'admin_deactivate_user' END,
    'app_users',
    p_target_user_id,
    jsonb_build_object(
      'target_email', v_target.email,
      'is_active', p_is_active,
      'sessions_revoked', v_revoked_sessions
    ),
    COALESCE(v_clean_reason, CASE WHEN p_is_active THEN 'Account restored.' ELSE 'Account deactivated.' END)
  );

  RETURN jsonb_build_object(
    'user_id', p_target_user_id,
    'email', v_target.email,
    'role', COALESCE((SELECT role FROM public.user_roles WHERE user_id = p_target_user_id LIMIT 1), v_target_role),
    'is_active', p_is_active,
    'sessionsRevoked', v_revoked_sessions > 0
  );
END;
$$;

DROP FUNCTION IF EXISTS public.admin_purge_user_domain_data(uuid, text);
CREATE OR REPLACE FUNCTION public.admin_purge_user_domain_data(
  p_target_user_id uuid,
  p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_actor uuid := public.app_uid();
  v_target public.app_users%ROWTYPE;
  v_target_role text;
  v_clean_reason text := COALESCE(NULLIF(trim(COALESCE(p_reason, '')), ''), 'Permanent account deletion by administrator.');
  v_student_id uuid;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Unauthorized: administrator privileges required.';
  END IF;

  IF p_target_user_id = v_actor THEN
    RAISE EXCEPTION 'Security policy: you cannot delete your own logged-in administrator account.';
  END IF;

  SELECT * INTO v_target FROM public.app_users WHERE id = p_target_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target user account not found.';
  END IF;

  IF lower(v_target.email) = 'karthikhruth@gmail.com' THEN
    RAISE EXCEPTION 'Protected account: primary Super Admin cannot be permanently deleted.';
  END IF;

  SELECT role INTO v_target_role FROM public.user_roles WHERE user_id = p_target_user_id LIMIT 1;
  IF v_target_role IN ('super_admin', 'admin', 'teacher', 'pending_staff') AND NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Security policy: only the Super Admin may permanently delete staff or administrative accounts.';
  END IF;

  SELECT id INTO v_student_id FROM public.students WHERE user_id = p_target_user_id LIMIT 1;

  -- Record immutable deletion audit log before deleting app_users (actor_user_id preserved, target reference deleted cleanly)
  INSERT INTO public.audit_logs (
    actor_user_id,
    actor_role,
    action,
    target_table,
    target_id,
    old_values,
    reason
  )
  VALUES (
    v_actor,
    public.current_user_role(),
    'admin_permanently_delete_user',
    'app_users',
    p_target_user_id,
    jsonb_build_object(
      'deleted_email', v_target.email,
      'deleted_role', v_target_role,
      'deleted_student_id', v_student_id
    ),
    v_clean_reason
  );

  -- Detach attribution columns if any foreign key still restricts deletion
  UPDATE public.result_publications SET acted_by = NULL WHERE acted_by = p_target_user_id;

  -- Cascade cleanly removes manual_auth_sessions, user_roles, students, assignments, attempts, results, staff_profiles
  DELETE FROM public.app_users WHERE id = p_target_user_id;

  RETURN jsonb_build_object(
    'deleted', true,
    'target_user_id', p_target_user_id,
    'target_email', v_target.email
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 7. Update Security Self-Audit RPC for Manual PostgreSQL Auth Mode
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_run_security_audit()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_rls_missing integer := 0;
  v_questions_non_staff_policies integer := 0;
  v_results_student_published_only boolean := false;
  v_exposed_auth_tables integer := 0;
  v_audit_mutable_policies integer := 0;
  v_eval_trigger_enabled boolean := false;
  v_assign_role_locked boolean := false;
  v_checks jsonb;
BEGIN
  IF NOT public.is_staff() THEN
    RAISE EXCEPTION 'Unauthorized: staff access required.';
  END IF;

  SELECT count(*)
  INTO v_rls_missing
  FROM pg_catalog.pg_tables t
  WHERE t.schemaname = 'public'
    AND t.tablename IN (
      'app_users', 'manual_auth_sessions',
      'user_roles', 'students', 'quiz_sets', 'questions',
      'exam_schedules', 'student_assignments', 'quiz_attempts',
      'student_answers', 'exam_results', 'result_publications',
      'audit_logs', 'staff_profiles'
    )
    AND t.rowsecurity = false;

  SELECT count(*)
  INTO v_questions_non_staff_policies
  FROM pg_catalog.pg_policies p
  WHERE p.schemaname = 'public'
    AND p.tablename = 'questions'
    AND (p.qual IS NULL OR p.qual NOT LIKE '%is_staff%');

  SELECT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_policies p
    WHERE p.schemaname = 'public'
      AND p.tablename = 'exam_results'
      AND p.cmd = 'SELECT'
      AND p.qual LIKE '%published%'
  ) INTO v_results_student_published_only;

  SELECT count(*)
  INTO v_exposed_auth_tables
  FROM information_schema.role_table_grants g
  WHERE g.table_schema = 'public'
    AND g.table_name IN ('app_users', 'manual_auth_sessions')
    AND g.grantee IN ('PUBLIC', 'anon', 'authenticated');

  SELECT NOT EXISTS (
    SELECT 1
    FROM information_schema.role_routine_grants g
    WHERE g.routine_schema = 'public'
      AND g.routine_name IN ('assign_staff_role', '_issue_manual_session', '_build_manual_account_payload')
      AND g.privilege_type = 'EXECUTE'
      AND g.grantee IN ('PUBLIC', 'anon', 'authenticated')
  ) INTO v_assign_role_locked;

  SELECT count(*)
  INTO v_audit_mutable_policies
  FROM pg_catalog.pg_policies p
  WHERE p.schemaname = 'public'
    AND p.tablename IN ('audit_logs', 'result_publications')
    AND p.cmd IN ('UPDATE', 'DELETE', 'ALL');

  SELECT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_trigger t
    JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid
    WHERE c.relname = 'quiz_attempts'
      AND t.tgname = 'trg_evaluate_attempt_on_submit'
      AND t.tgenabled <> 'D'
  ) INTO v_eval_trigger_enabled;

  v_checks := jsonb_build_array(
    jsonb_build_object('id', 'rls_enabled', 'label', 'Row Level Security enabled on all 14 core & auth tables', 'passed', v_rls_missing = 0),
    jsonb_build_object('id', 'answer_key_isolated', 'label', 'Answer keys (questions table) restricted strictly to staff', 'passed', v_questions_non_staff_policies = 0),
    jsonb_build_object('id', 'result_publication_gate', 'label', 'Students can only read published results', 'passed', v_results_student_published_only),
    jsonb_build_object('id', 'auth_tables_locked', 'label', 'Manual auth credential & session tables isolated from REST', 'passed', v_exposed_auth_tables = 0),
    jsonb_build_object('id', 'privilege_escalation_locked', 'label', 'Privileged role & session issuers locked against direct client calls', 'passed', v_assign_role_locked),
    jsonb_build_object('id', 'immutable_audit_trail', 'label', 'Audit logs and publication approvals are append-only', 'passed', v_audit_mutable_policies = 0),
    jsonb_build_object('id', 'server_grading_trigger', 'label', 'Server-side automatic grading trigger is active on quiz_attempts', 'passed', v_eval_trigger_enabled)
  );

  RETURN jsonb_build_object(
    'checked_at', now(),
    'all_passed', (
      v_rls_missing = 0
      AND v_questions_non_staff_policies = 0
      AND v_results_student_published_only
      AND v_exposed_auth_tables = 0
      AND v_assign_role_locked
      AND v_audit_mutable_policies = 0
      AND v_eval_trigger_enabled
    ),
    'checks', v_checks
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 8. Dynamically Upgrade Remaining public Functions (auth.uid() -> app_uid())
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  r RECORD;
  v_def text;
  v_new_def text;
BEGIN
  FOR r IN
    SELECT p.oid, p.proname
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.prokind = 'f'
      AND p.proname NOT IN ('app_uid', 'handle_new_auth_user')
      AND p.prosrc ~ 'auth\.uid\s*\(\)'
  LOOP
    v_def := pg_catalog.pg_get_functiondef(r.oid);
    v_new_def := regexp_replace(v_def, 'auth\.uid\s*\(\)', 'public.app_uid()', 'g');
    IF v_new_def <> v_def THEN
      EXECUTE v_new_def;
    END IF;
  END LOOP;
END $$;

-- ----------------------------------------------------------------------------
-- 9. Dynamically Upgrade All Existing RLS Policies to Check public.app_uid()
--    Accepts anon + authenticated transport so session-validated requests pass
--    PostgreSQL RLS while unauthenticated requests fail with zero rows.
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  r RECORD;
  v_using text;
  v_check text;
  v_roles text;
  v_sql text;
BEGIN
  FOR r IN
    SELECT
      schemaname,
      tablename,
      policyname,
      permissive,
      roles,
      cmd,
      qual,
      with_check
    FROM pg_catalog.pg_policies
    WHERE schemaname = 'public'
      AND tablename NOT IN ('app_users', 'manual_auth_sessions')
  LOOP
    v_using := CASE
      WHEN r.qual IS NOT NULL THEN regexp_replace(r.qual, 'auth\.uid\s*\(\)', 'public.app_uid()', 'g')
      ELSE NULL
    END;

    v_check := CASE
      WHEN r.with_check IS NOT NULL THEN regexp_replace(r.with_check, 'auth\.uid\s*\(\)', 'public.app_uid()', 'g')
      ELSE NULL
    END;

    IF 'authenticated' = ANY(r.roles) OR 'anon' = ANY(r.roles) THEN
      v_roles := 'anon, authenticated';
    ELSIF 'public' = ANY(r.roles) THEN
      v_roles := 'PUBLIC';
    ELSE
      v_roles := array_to_string(r.roles, ', ');
    END IF;

    EXECUTE format('DROP POLICY IF EXISTS %I ON %I.%I;', r.policyname, r.schemaname, r.tablename);

    v_sql := format(
      'CREATE POLICY %I ON %I.%I AS %s FOR %s TO %s',
      r.policyname,
      r.schemaname,
      r.tablename,
      r.permissive,
      r.cmd,
      v_roles
    );

    IF v_using IS NOT NULL AND r.cmd IN ('SELECT', 'UPDATE', 'DELETE', 'ALL') THEN
      v_sql := v_sql || ' USING (' || v_using || ')';
    END IF;

    IF v_check IS NOT NULL AND r.cmd IN ('INSERT', 'UPDATE', 'ALL') THEN
      v_sql := v_sql || ' WITH CHECK (' || v_check || ')';
    END IF;

    EXECUTE v_sql || ';';
  END LOOP;
END $$;

-- ----------------------------------------------------------------------------
-- 10. Clean Function Execution Grants for Manual Auth Session Architecture
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  r RECORD;
  v_sig text;
  v_private_funcs text[] := ARRAY[
    'assign_staff_role',
    'handle_new_auth_user',
    '_issue_manual_session',
    '_build_manual_account_payload',
    'evaluate_quiz_attempt_internal',
    'build_sanitized_exam_payload',
    '_serialize_exam_security_state',
    '_flush_attempt_answers_internal',
    '_process_security_event_internal',
    '_check_and_bump_rate_limit',
    '_emit_security_alert_internal',
    'set_updated_at',
    'normalize_student_fields',
    'normalize_staff_fields',
    'trg_fn_evaluate_attempt_on_submit',
    'trg_fn_exam_security_on_attempt_finish',
    'trg_fn_immutable_exam_security_events'
  ];
BEGIN
  FOR r IN
    SELECT p.oid, p.proname
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.prokind = 'f'
  LOOP
    v_sig := r.oid::regprocedure::text;
    IF r.proname = ANY(v_private_funcs) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated;', v_sig);
    ELSE
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC;', v_sig);
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO anon, authenticated;', v_sig);
    END IF;
  END LOOP;
END $$;
