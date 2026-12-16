-- ============================================================================
-- Phase 2 Migration 002: Security Functions, Triggers & Row Level Security
-- Student Progress Tracking and Online Examination Management System
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Security Helper Functions (SECURITY DEFINER avoids recursive RLS checks)
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.current_user_role()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT ur.role
  FROM public.user_roles ur
  WHERE ur.user_id = auth.uid()
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.is_staff()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(public.current_user_role() IN ('admin', 'teacher'), false);
$$;

CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(public.current_user_role() = 'admin', false);
$$;

CREATE OR REPLACE FUNCTION public.current_student_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT s.id
  FROM public.students s
  WHERE s.user_id = auth.uid()
  LIMIT 1;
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
    WHERE s.user_id = auth.uid()
      AND s.status = 'approved'
  );
$$;

-- ----------------------------------------------------------------------------
-- 2. Auth Signup Trigger: Auto-create pending student profile & student role
--    Client-supplied roles are ignored; self-signup can never become admin.
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.handle_new_auth_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_roll_number text;
  v_full_name text;
BEGIN
  v_roll_number := upper(trim(COALESCE(NEW.raw_user_meta_data ->> 'roll_number', '')));
  v_full_name := trim(regexp_replace(COALESCE(NEW.raw_user_meta_data ->> 'full_name', ''), '\s+', ' ', 'g'));

  IF v_roll_number <> '' THEN
    IF v_full_name = '' THEN
      RAISE EXCEPTION 'Student full name is required for registration';
    END IF;

    INSERT INTO public.user_roles (user_id, role)
    VALUES (NEW.id, 'student')
    ON CONFLICT (user_id) DO NOTHING;

    INSERT INTO public.students (user_id, roll_number, full_name, email, status)
    VALUES (NEW.id, v_roll_number, v_full_name, lower(trim(NEW.email)), 'pending_approval');
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_new_auth_user();

-- ----------------------------------------------------------------------------
-- 3. Public / Diagnostic RPCs (Expose zero personal or answer-key data)
-- ----------------------------------------------------------------------------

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
    SELECT EXISTS (
      SELECT 1 FROM public.students WHERE lower(trim(email)) = v_email
    ) INTO v_email_taken;
  END IF;

  RETURN jsonb_build_object(
    'roll_available', NOT v_roll_taken,
    'email_available', NOT v_email_taken
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.verify_database_health()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_table_count integer;
  v_quiz_set_count integer;
BEGIN
  SELECT count(*)
  INTO v_table_count
  FROM information_schema.tables
  WHERE table_schema = 'public'
    AND table_name IN (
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
      'audit_logs'
    );

  SELECT count(*) INTO v_quiz_set_count FROM public.quiz_sets;

  RETURN jsonb_build_object(
    'schema_ready', v_table_count = 11,
    'tables_found', v_table_count,
    'expected_tables', 11,
    'quiz_set_count', v_quiz_set_count,
    'checked_at', now()
  );
END;
$$;

-- Staff-promotion helper restricted strictly to SQL Editor / service_role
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
  v_clean_role text := lower(trim(COALESCE(p_role, '')));
BEGIN
  IF v_clean_role NOT IN ('admin', 'teacher') THEN
    RAISE EXCEPTION 'Invalid staff role: %. Must be admin or teacher.', p_role;
  END IF;

  SELECT id INTO v_user_id
  FROM auth.users
  WHERE lower(email) = lower(trim(p_email))
  LIMIT 1;

  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'No Supabase Auth user found with email %', p_email;
  END IF;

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
    jsonb_build_object('email', lower(trim(p_email)), 'role', v_clean_role),
    'Assigned via SQL administrative setup'
  );

  RETURN jsonb_build_object('user_id', v_user_id, 'role', v_clean_role);
END;
$$;

REVOKE ALL ON FUNCTION public.assign_staff_role(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_registration_availability(text, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_database_health() TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.current_user_role() TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_staff() TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_admin() TO authenticated;
GRANT EXECUTE ON FUNCTION public.current_student_id() TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_approved_student() TO authenticated;

-- ----------------------------------------------------------------------------
-- 4. Enable Row Level Security (RLS) on All Tables
-- ----------------------------------------------------------------------------

ALTER TABLE public.user_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.students ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quiz_sets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.exam_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.student_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quiz_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.student_answers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.exam_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.result_publications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

-- ----------------------------------------------------------------------------
-- 5. RLS Policies
-- ----------------------------------------------------------------------------

-- user_roles
DROP POLICY IF EXISTS user_roles_select_own_or_staff ON public.user_roles;
CREATE POLICY user_roles_select_own_or_staff
  ON public.user_roles FOR SELECT
  TO authenticated
  USING (user_id = auth.uid() OR public.is_staff());

DROP POLICY IF EXISTS user_roles_manage_admin ON public.user_roles;
CREATE POLICY user_roles_manage_admin
  ON public.user_roles FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- students
DROP POLICY IF EXISTS students_select_own_or_staff ON public.students;
CREATE POLICY students_select_own_or_staff
  ON public.students FOR SELECT
  TO authenticated
  USING (user_id = auth.uid() OR public.is_staff());

DROP POLICY IF EXISTS students_insert_staff ON public.students;
CREATE POLICY students_insert_staff
  ON public.students FOR INSERT
  TO authenticated
  WITH CHECK (public.is_staff());

DROP POLICY IF EXISTS students_update_staff ON public.students;
CREATE POLICY students_update_staff
  ON public.students FOR UPDATE
  TO authenticated
  USING (public.is_staff())
  WITH CHECK (public.is_staff());

DROP POLICY IF EXISTS students_delete_admin ON public.students;
CREATE POLICY students_delete_admin
  ON public.students FOR DELETE
  TO authenticated
  USING (public.is_admin());

-- quiz_sets (students only see sets assigned to them; staff see all)
DROP POLICY IF EXISTS quiz_sets_select_staff_or_assigned ON public.quiz_sets;
CREATE POLICY quiz_sets_select_staff_or_assigned
  ON public.quiz_sets FOR SELECT
  TO authenticated
  USING (
    public.is_staff()
    OR (
      public.is_approved_student()
      AND is_active = true
      AND EXISTS (
        SELECT 1
        FROM public.student_assignments sa
        WHERE sa.student_id = public.current_student_id()
          AND sa.quiz_set_id = quiz_sets.id
      )
    )
  );

DROP POLICY IF EXISTS quiz_sets_manage_staff ON public.quiz_sets;
CREATE POLICY quiz_sets_manage_staff
  ON public.quiz_sets FOR ALL
  TO authenticated
  USING (public.is_staff())
  WITH CHECK (public.is_staff());

-- questions (strictly staff-only direct access; students fetch sanitized questions via RPC)
DROP POLICY IF EXISTS questions_manage_staff_only ON public.questions;
CREATE POLICY questions_manage_staff_only
  ON public.questions FOR ALL
  TO authenticated
  USING (public.is_staff())
  WITH CHECK (public.is_staff());

-- exam_schedules (students only see available exams assigned to them)
DROP POLICY IF EXISTS exam_schedules_select_staff_or_assigned ON public.exam_schedules;
CREATE POLICY exam_schedules_select_staff_or_assigned
  ON public.exam_schedules FOR SELECT
  TO authenticated
  USING (
    public.is_staff()
    OR (
      public.is_approved_student()
      AND is_available = true
      AND EXISTS (
        SELECT 1
        FROM public.student_assignments sa
        WHERE sa.student_id = public.current_student_id()
          AND sa.exam_schedule_id = exam_schedules.id
      )
    )
  );

DROP POLICY IF EXISTS exam_schedules_manage_staff ON public.exam_schedules;
CREATE POLICY exam_schedules_manage_staff
  ON public.exam_schedules FOR ALL
  TO authenticated
  USING (public.is_staff())
  WITH CHECK (public.is_staff());

-- student_assignments
DROP POLICY IF EXISTS student_assignments_select_own_or_staff ON public.student_assignments;
CREATE POLICY student_assignments_select_own_or_staff
  ON public.student_assignments FOR SELECT
  TO authenticated
  USING (student_id = public.current_student_id() OR public.is_staff());

DROP POLICY IF EXISTS student_assignments_manage_staff ON public.student_assignments;
CREATE POLICY student_assignments_manage_staff
  ON public.student_assignments FOR ALL
  TO authenticated
  USING (public.is_staff())
  WITH CHECK (public.is_staff());

-- quiz_attempts
DROP POLICY IF EXISTS quiz_attempts_select_own_or_staff ON public.quiz_attempts;
CREATE POLICY quiz_attempts_select_own_or_staff
  ON public.quiz_attempts FOR SELECT
  TO authenticated
  USING (student_id = public.current_student_id() OR public.is_staff());

DROP POLICY IF EXISTS quiz_attempts_manage_staff ON public.quiz_attempts;
CREATE POLICY quiz_attempts_manage_staff
  ON public.quiz_attempts FOR ALL
  TO authenticated
  USING (public.is_staff())
  WITH CHECK (public.is_staff());

-- student_answers
DROP POLICY IF EXISTS student_answers_select_own_or_staff ON public.student_answers;
CREATE POLICY student_answers_select_own_or_staff
  ON public.student_answers FOR SELECT
  TO authenticated
  USING (
    public.is_staff()
    OR EXISTS (
      SELECT 1
      FROM public.quiz_attempts qa
      WHERE qa.id = student_answers.attempt_id
        AND qa.student_id = public.current_student_id()
    )
  );

DROP POLICY IF EXISTS student_answers_manage_staff ON public.student_answers;
CREATE POLICY student_answers_manage_staff
  ON public.student_answers FOR ALL
  TO authenticated
  USING (public.is_staff())
  WITH CHECK (public.is_staff());

-- exam_results (students can ONLY read their own PUBLISHED results)
DROP POLICY IF EXISTS exam_results_select_published_own_or_staff ON public.exam_results;
CREATE POLICY exam_results_select_published_own_or_staff
  ON public.exam_results FOR SELECT
  TO authenticated
  USING (
    public.is_staff()
    OR (
      student_id = public.current_student_id()
      AND result_status = 'published'
    )
  );

DROP POLICY IF EXISTS exam_results_manage_staff ON public.exam_results;
CREATE POLICY exam_results_manage_staff
  ON public.exam_results FOR ALL
  TO authenticated
  USING (public.is_staff())
  WITH CHECK (public.is_staff());

-- result_publications (immutable staff log)
DROP POLICY IF EXISTS result_publications_select_staff ON public.result_publications;
CREATE POLICY result_publications_select_staff
  ON public.result_publications FOR SELECT
  TO authenticated
  USING (public.is_staff());

DROP POLICY IF EXISTS result_publications_insert_staff ON public.result_publications;
CREATE POLICY result_publications_insert_staff
  ON public.result_publications FOR INSERT
  TO authenticated
  WITH CHECK (public.is_staff() AND acted_by = auth.uid());

-- audit_logs (immutable staff audit log)
DROP POLICY IF EXISTS audit_logs_select_staff ON public.audit_logs;
CREATE POLICY audit_logs_select_staff
  ON public.audit_logs FOR SELECT
  TO authenticated
  USING (public.is_staff());

DROP POLICY IF EXISTS audit_logs_insert_staff ON public.audit_logs;
CREATE POLICY audit_logs_insert_staff
  ON public.audit_logs FOR INSERT
  TO authenticated
  WITH CHECK (public.is_staff() AND actor_user_id = auth.uid());
