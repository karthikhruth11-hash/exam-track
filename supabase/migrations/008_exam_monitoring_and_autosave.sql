-- ============================================================================
-- Phase 8 Migration 008: Timer Sync, Batch Autosave, Auto-Submit & Monitoring
-- Student Progress Tracking and Online Examination Management System
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Student batch autosave sync (handles reconnect recovery after offline drops)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.student_sync_exam_answers(
  p_attempt_id uuid,
  p_answers jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_student_id uuid := public.current_student_id();
  v_attempt public.quiz_attempts%ROWTYPE;
  v_item jsonb;
  v_q_id uuid;
  v_opt text;
  v_marked boolean;
  v_valid_question boolean;
  v_synced integer := 0;
BEGIN
  IF v_student_id IS NULL OR NOT public.is_approved_student() THEN
    RAISE EXCEPTION 'Unauthorized: approved student session required.';
  END IF;

  SELECT *
  INTO v_attempt
  FROM public.quiz_attempts
  WHERE id = p_attempt_id
    AND student_id = v_student_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Examination attempt not found.';
  END IF;

  IF v_attempt.status <> 'in_progress' THEN
    RETURN jsonb_build_object(
      'synced_count', 0,
      'status', v_attempt.status,
      'submitted_at', v_attempt.submitted_at,
      'deadline_at', v_attempt.deadline_at,
      'server_now', now(),
      'locked', true
    );
  END IF;

  IF now() > v_attempt.deadline_at THEN
    UPDATE public.quiz_attempts
    SET
      status = 'auto_submitted',
      submitted_at = v_attempt.deadline_at
    WHERE id = v_attempt.id;

    RETURN jsonb_build_object(
      'synced_count', 0,
      'status', 'auto_submitted',
      'submitted_at', v_attempt.deadline_at,
      'deadline_at', v_attempt.deadline_at,
      'server_now', now(),
      'locked', true
    );
  END IF;

  IF p_answers IS NOT NULL AND jsonb_typeof(p_answers) = 'array' THEN
    FOR v_item IN SELECT * FROM jsonb_array_elements(p_answers)
    LOOP
      v_q_id := (v_item ->> 'question_id')::uuid;
      v_opt := NULLIF(upper(trim(COALESCE(v_item ->> 'selected_option', ''))), '');
      v_marked := COALESCE((v_item ->> 'is_marked_for_review')::boolean, false);

      IF v_opt IS NOT NULL AND v_opt NOT IN ('A', 'B', 'C', 'D') THEN
        CONTINUE;
      END IF;

      SELECT EXISTS (
        SELECT 1
        FROM jsonb_array_elements(v_attempt.question_order) AS elem
        WHERE (elem ->> 'question_id')::uuid = v_q_id
      ) INTO v_valid_question;

      IF v_valid_question THEN
        INSERT INTO public.student_answers (
          attempt_id,
          question_id,
          selected_option,
          is_marked_for_review,
          answered_at
        )
        VALUES (
          v_attempt.id,
          v_q_id,
          v_opt,
          v_marked,
          now()
        )
        ON CONFLICT (attempt_id, question_id)
        DO UPDATE SET
          selected_option = EXCLUDED.selected_option,
          is_marked_for_review = EXCLUDED.is_marked_for_review,
          answered_at = now(),
          updated_at = now();

        v_synced := v_synced + 1;
      END IF;
    END LOOP;
  END IF;

  UPDATE public.quiz_attempts
  SET last_saved_at = now()
  WHERE id = v_attempt.id;

  RETURN jsonb_build_object(
    'synced_count', v_synced,
    'status', 'in_progress',
    'deadline_at', v_attempt.deadline_at,
    'server_now', now(),
    'locked', false
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 2. Lightweight server-authoritative timer sync & auto-expiry check
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.student_check_exam_timer(
  p_attempt_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_student_id uuid := public.current_student_id();
  v_attempt public.quiz_attempts%ROWTYPE;
BEGIN
  IF v_student_id IS NULL OR NOT public.is_approved_student() THEN
    RAISE EXCEPTION 'Unauthorized: approved student session required.';
  END IF;

  SELECT *
  INTO v_attempt
  FROM public.quiz_attempts
  WHERE id = p_attempt_id
    AND student_id = v_student_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Examination attempt not found.';
  END IF;

  IF v_attempt.status = 'in_progress' AND now() > v_attempt.deadline_at THEN
    UPDATE public.quiz_attempts
    SET
      status = 'auto_submitted',
      submitted_at = v_attempt.deadline_at
    WHERE id = v_attempt.id
    RETURNING * INTO v_attempt;
  END IF;

  RETURN jsonb_build_object(
    'attempt_id', v_attempt.id,
    'status', v_attempt.status,
    'deadline_at', v_attempt.deadline_at,
    'submitted_at', v_attempt.submitted_at,
    'server_now', now()
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 3. Admin: Update an examination schedule (duration, dates, marks, visibility)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_update_exam_schedule(
  p_exam_schedule_id uuid,
  p_title text,
  p_description text DEFAULT NULL,
  p_default_quiz_set_id uuid DEFAULT NULL,
  p_exam_date date DEFAULT CURRENT_DATE,
  p_starts_at timestamptz DEFAULT now(),
  p_ends_at timestamptz DEFAULT (now() + interval '1 hour'),
  p_duration_minutes integer DEFAULT 30,
  p_total_questions integer DEFAULT 20,
  p_total_marks numeric DEFAULT 20,
  p_is_available boolean DEFAULT false
)
RETURNS public.exam_schedules
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_existing public.exam_schedules%ROWTYPE;
  v_updated public.exam_schedules%ROWTYPE;
  v_clean_title text := trim(regexp_replace(COALESCE(p_title, ''), '\s+', ' ', 'g'));
BEGIN
  IF NOT public.is_staff() THEN
    RAISE EXCEPTION 'Unauthorized: staff access required.';
  END IF;

  IF v_clean_title = '' THEN
    RAISE EXCEPTION 'Examination title is required.';
  END IF;

  IF p_ends_at <= p_starts_at THEN
    RAISE EXCEPTION 'Examination end time must be after start time.';
  END IF;

  IF p_duration_minutes IS NULL OR p_duration_minutes < 1 THEN
    RAISE EXCEPTION 'Duration must be at least 1 minute.';
  END IF;

  SELECT * INTO v_existing FROM public.exam_schedules WHERE id = p_exam_schedule_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Examination schedule not found.';
  END IF;

  UPDATE public.exam_schedules
  SET
    title = v_clean_title,
    description = NULLIF(trim(COALESCE(p_description, '')), ''),
    default_quiz_set_id = p_default_quiz_set_id,
    exam_date = p_exam_date,
    starts_at = p_starts_at,
    ends_at = p_ends_at,
    duration_minutes = p_duration_minutes,
    total_questions = COALESCE(p_total_questions, 20),
    total_marks = COALESCE(p_total_marks, 20),
    is_available = COALESCE(p_is_available, false)
  WHERE id = p_exam_schedule_id
  RETURNING * INTO v_updated;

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
    public.current_user_role(),
    'exam_schedule_updated',
    'exam_schedules',
    p_exam_schedule_id,
    jsonb_build_object(
      'title', v_existing.title,
      'duration_minutes', v_existing.duration_minutes,
      'is_available', v_existing.is_available
    ),
    jsonb_build_object(
      'title', v_updated.title,
      'duration_minutes', v_updated.duration_minutes,
      'is_available', v_updated.is_available
    ),
    'Updated examination schedule'
  );

  RETURN v_updated;
END;
$$;

-- ----------------------------------------------------------------------------
-- 4. Admin: Sweep expired attempts and return live submission monitoring rows
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_close_expired_attempts(
  p_exam_schedule_id uuid
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_closed_count integer := 0;
BEGIN
  IF NOT public.is_staff() THEN
    RAISE EXCEPTION 'Unauthorized: staff access required.';
  END IF;

  UPDATE public.quiz_attempts
  SET
    status = 'auto_submitted',
    submitted_at = deadline_at
  WHERE exam_schedule_id = p_exam_schedule_id
    AND status = 'in_progress'
    AND deadline_at < now();

  GET DIAGNOSTICS v_closed_count = ROW_COUNT;
  RETURN v_closed_count;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_get_exam_monitor(
  p_exam_schedule_id uuid
)
RETURNS TABLE (
  assignment_id uuid,
  student_id uuid,
  roll_number text,
  full_name text,
  quiz_set_title text,
  max_attempts integer,
  attempts_used bigint,
  latest_attempt_id uuid,
  latest_attempt_number integer,
  attempt_status text,
  started_at timestamptz,
  deadline_at timestamptz,
  last_saved_at timestamptz,
  submitted_at timestamptz,
  answered_count bigint,
  total_questions integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_schedule public.exam_schedules%ROWTYPE;
BEGIN
  IF NOT public.is_staff() THEN
    RAISE EXCEPTION 'Unauthorized: staff access required.';
  END IF;

  SELECT * INTO v_schedule FROM public.exam_schedules WHERE id = p_exam_schedule_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Examination schedule not found.';
  END IF;

  -- Ensure expired active attempts are marked auto_submitted on the server
  PERFORM public.admin_close_expired_attempts(p_exam_schedule_id);

  RETURN QUERY
  SELECT
    sa.id AS assignment_id,
    s.id AS student_id,
    s.roll_number,
    s.full_name,
    qs.title AS quiz_set_title,
    sa.max_attempts,
    (SELECT count(*) FROM public.quiz_attempts qa_c WHERE qa_c.assignment_id = sa.id) AS attempts_used,
    latest.id AS latest_attempt_id,
    latest.attempt_number AS latest_attempt_number,
    COALESCE(latest.status, 'not_started') AS attempt_status,
    latest.started_at,
    latest.deadline_at,
    latest.last_saved_at,
    latest.submitted_at,
    COALESCE(
      (
        SELECT count(*)
        FROM public.student_answers ans
        WHERE ans.attempt_id = latest.id
          AND ans.selected_option IS NOT NULL
      ),
      0
    ) AS answered_count,
    v_schedule.total_questions
  FROM public.student_assignments sa
  JOIN public.students s ON s.id = sa.student_id
  JOIN public.quiz_sets qs ON qs.id = sa.quiz_set_id
  LEFT JOIN LATERAL (
    SELECT qa.*
    FROM public.quiz_attempts qa
    WHERE qa.assignment_id = sa.id
    ORDER BY qa.attempt_number DESC
    LIMIT 1
  ) latest ON true
  WHERE sa.exam_schedule_id = p_exam_schedule_id
  ORDER BY s.roll_number ASC;
END;
$$;

-- ----------------------------------------------------------------------------
-- 5. Admin-only: Explicitly authorize one additional attempt (audited)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_authorize_extra_attempt(
  p_assignment_id uuid,
  p_reason text
)
RETURNS public.student_assignments
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_assignment public.student_assignments%ROWTYPE;
  v_updated public.student_assignments%ROWTYPE;
  v_student public.students%ROWTYPE;
  v_clean_reason text := NULLIF(trim(COALESCE(p_reason, '')), '');
  v_has_active boolean := false;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Unauthorized: only an administrator can authorize an extra examination attempt.';
  END IF;

  IF v_clean_reason IS NULL THEN
    RAISE EXCEPTION 'An audit reason is required to authorize another examination attempt.';
  END IF;

  SELECT *
  INTO v_assignment
  FROM public.student_assignments
  WHERE id = p_assignment_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Student assignment not found.';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.quiz_attempts
    WHERE assignment_id = p_assignment_id
      AND status = 'in_progress'
  ) INTO v_has_active;

  IF v_has_active THEN
    RAISE EXCEPTION 'This student still has an attempt in progress. Wait until it finishes or expires first.';
  END IF;

  SELECT * INTO v_student FROM public.students WHERE id = v_assignment.student_id;

  UPDATE public.student_assignments
  SET max_attempts = max_attempts + 1
  WHERE id = p_assignment_id
  RETURNING * INTO v_updated;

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
    public.current_user_role(),
    'extra_attempt_authorized',
    'student_assignments',
    p_assignment_id,
    jsonb_build_object(
      'roll_number', v_student.roll_number,
      'max_attempts', v_assignment.max_attempts
    ),
    jsonb_build_object(
      'roll_number', v_student.roll_number,
      'max_attempts', v_updated.max_attempts
    ),
    v_clean_reason
  );

  RETURN v_updated;
END;
$$;

GRANT EXECUTE ON FUNCTION public.student_sync_exam_answers(uuid, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.student_check_exam_timer(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_update_exam_schedule(uuid, text, text, uuid, date, timestamptz, timestamptz, integer, integer, numeric, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_close_expired_attempts(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_get_exam_monitor(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_authorize_extra_attempt(uuid, text) TO authenticated;
