-- ============================================================================
-- Phase 6 Migration 006: Exam Schedules & Individual/Bulk Paper Assignments
-- Student Progress Tracking and Online Examination Management System
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. List and Create Examination Schedules (Staff only)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_list_exam_schedules()
RETURNS TABLE (
  id uuid,
  title text,
  description text,
  default_quiz_set_id uuid,
  default_quiz_set_title text,
  exam_date date,
  starts_at timestamptz,
  ends_at timestamptz,
  duration_minutes integer,
  total_questions integer,
  total_marks numeric,
  is_available boolean,
  assigned_count bigint,
  created_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_staff() THEN
    RAISE EXCEPTION 'Unauthorized: staff access required.';
  END IF;

  RETURN QUERY
  SELECT
    es.id,
    es.title,
    es.description,
    es.default_quiz_set_id,
    qs.title AS default_quiz_set_title,
    es.exam_date,
    es.starts_at,
    es.ends_at,
    es.duration_minutes,
    es.total_questions,
    es.total_marks,
    es.is_available,
    count(sa.id) AS assigned_count,
    es.created_at
  FROM public.exam_schedules es
  LEFT JOIN public.quiz_sets qs ON qs.id = es.default_quiz_set_id
  LEFT JOIN public.student_assignments sa ON sa.exam_schedule_id = es.id
  GROUP BY es.id, qs.title
  ORDER BY es.exam_date DESC, es.starts_at DESC;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_create_exam_schedule(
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
  v_clean_title text := trim(regexp_replace(COALESCE(p_title, ''), '\s+', ' ', 'g'));
  v_created public.exam_schedules%ROWTYPE;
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

  INSERT INTO public.exam_schedules (
    title,
    description,
    default_quiz_set_id,
    exam_date,
    starts_at,
    ends_at,
    duration_minutes,
    total_questions,
    total_marks,
    is_available,
    created_by
  )
  VALUES (
    v_clean_title,
    NULLIF(trim(COALESCE(p_description, '')), ''),
    p_default_quiz_set_id,
    p_exam_date,
    p_starts_at,
    p_ends_at,
    p_duration_minutes,
    COALESCE(p_total_questions, 20),
    COALESCE(p_total_marks, 20),
    COALESCE(p_is_available, false),
    auth.uid()
  )
  RETURNING * INTO v_created;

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
    public.current_user_role(),
    'exam_schedule_created',
    'exam_schedules',
    v_created.id,
    jsonb_build_object(
      'title', v_created.title,
      'exam_date', v_created.exam_date,
      'duration_minutes', v_created.duration_minutes,
      'is_available', v_created.is_available
    ),
    'Created examination schedule'
  );

  RETURN v_created;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_toggle_exam_availability(
  p_exam_schedule_id uuid,
  p_is_available boolean
)
RETURNS public.exam_schedules
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_existing public.exam_schedules%ROWTYPE;
  v_updated public.exam_schedules%ROWTYPE;
BEGIN
  IF NOT public.is_staff() THEN
    RAISE EXCEPTION 'Unauthorized: staff access required.';
  END IF;

  SELECT * INTO v_existing FROM public.exam_schedules WHERE id = p_exam_schedule_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Examination schedule not found.';
  END IF;

  UPDATE public.exam_schedules
  SET is_available = COALESCE(p_is_available, false)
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
    'exam_availability_changed',
    'exam_schedules',
    p_exam_schedule_id,
    jsonb_build_object('is_available', v_existing.is_available),
    jsonb_build_object('is_available', v_updated.is_available, 'title', v_updated.title),
    CASE WHEN v_updated.is_available THEN 'Opened exam availability' ELSE 'Closed exam availability' END
  );

  RETURN v_updated;
END;
$$;

-- ----------------------------------------------------------------------------
-- 2. Get approved students + current assignment status for an examination
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_get_exam_assignments(
  p_exam_schedule_id uuid
)
RETURNS TABLE (
  student_id uuid,
  roll_number text,
  full_name text,
  email text,
  assignment_id uuid,
  quiz_set_id uuid,
  quiz_set_title text,
  quiz_set_code text,
  assigned_at timestamptz,
  is_locked boolean,
  effective_locked boolean,
  reassignment_reason text,
  max_attempts integer,
  attempt_count bigint
)
LANGUAGE plpgsql
STABLE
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

  RETURN QUERY
  SELECT
    s.id AS student_id,
    s.roll_number,
    s.full_name,
    s.email,
    sa.id AS assignment_id,
    sa.quiz_set_id,
    qs.title AS quiz_set_title,
    qs.code AS quiz_set_code,
    sa.assigned_at,
    COALESCE(sa.is_locked, false) AS is_locked,
    (
      COALESCE(sa.is_locked, false)
      OR (v_schedule.is_available AND now() >= v_schedule.starts_at)
      OR count(qa.id) > 0
    ) AS effective_locked,
    sa.reassignment_reason,
    COALESCE(sa.max_attempts, 1) AS max_attempts,
    count(qa.id) AS attempt_count
  FROM public.students s
  LEFT JOIN public.student_assignments sa
    ON sa.student_id = s.id AND sa.exam_schedule_id = p_exam_schedule_id
  LEFT JOIN public.quiz_sets qs ON qs.id = sa.quiz_set_id
  LEFT JOIN public.quiz_attempts qa ON qa.assignment_id = sa.id
  WHERE s.status = 'approved'
  GROUP BY s.id, sa.id, qs.title, qs.code
  ORDER BY s.roll_number ASC;
END;
$$;

-- ----------------------------------------------------------------------------
-- 3. Assign or reassign an individual student's question paper (with lock & audit)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_assign_student_paper(
  p_exam_schedule_id uuid,
  p_student_id uuid,
  p_quiz_set_id uuid,
  p_override_locked boolean DEFAULT false,
  p_reason text DEFAULT NULL
)
RETURNS public.student_assignments
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_schedule public.exam_schedules%ROWTYPE;
  v_student public.students%ROWTYPE;
  v_quiz_set public.quiz_sets%ROWTYPE;
  v_existing public.student_assignments%ROWTYPE;
  v_saved public.student_assignments%ROWTYPE;
  v_attempt_count integer := 0;
  v_exam_started boolean := false;
  v_clean_reason text := NULLIF(trim(COALESCE(p_reason, '')), '');
  v_old_set_title text;
BEGIN
  IF NOT public.is_staff() THEN
    RAISE EXCEPTION 'Unauthorized: staff access required.';
  END IF;

  SELECT * INTO v_schedule FROM public.exam_schedules WHERE id = p_exam_schedule_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Examination schedule not found.';
  END IF;

  SELECT * INTO v_student FROM public.students WHERE id = p_student_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Student record not found.';
  END IF;
  IF v_student.status <> 'approved' THEN
    RAISE EXCEPTION 'Student % (%) is not approved and cannot be assigned an examination.',
      v_student.full_name, v_student.roll_number;
  END IF;

  SELECT * INTO v_quiz_set FROM public.quiz_sets WHERE id = p_quiz_set_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Question set not found.';
  END IF;
  IF NOT v_quiz_set.is_active THEN
    RAISE EXCEPTION '% is currently inactive. Activate it before assigning to students.', v_quiz_set.title;
  END IF;

  v_exam_started := v_schedule.is_available AND now() >= v_schedule.starts_at;

  SELECT *
  INTO v_existing
  FROM public.student_assignments
  WHERE exam_schedule_id = p_exam_schedule_id
    AND student_id = p_student_id
  FOR UPDATE;

  IF FOUND THEN
    SELECT count(*) INTO v_attempt_count
    FROM public.quiz_attempts
    WHERE assignment_id = v_existing.id;

    IF v_attempt_count > 0 THEN
      RAISE EXCEPTION 'Cannot reassign paper for % (%): student has already started an attempt.',
        v_student.full_name, v_student.roll_number;
    END IF;

    IF v_existing.quiz_set_id = p_quiz_set_id THEN
      RETURN v_existing;
    END IF;

    IF v_existing.is_locked OR v_exam_started THEN
      IF NOT public.is_admin() THEN
        RAISE EXCEPTION 'Assignment is locked because the examination has started. Only an administrator can override it.';
      END IF;
      IF NOT COALESCE(p_override_locked, false) OR v_clean_reason IS NULL THEN
        RAISE EXCEPTION 'Assignment is locked after examination start. Audited override requires an explicit confirmation and reason.';
      END IF;
    END IF;

    SELECT title INTO v_old_set_title FROM public.quiz_sets WHERE id = v_existing.quiz_set_id;

    UPDATE public.student_assignments
    SET
      quiz_set_id = p_quiz_set_id,
      assigned_by = auth.uid(),
      assigned_at = now(),
      reassignment_reason = v_clean_reason
    WHERE id = v_existing.id
    RETURNING * INTO v_saved;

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
      CASE
        WHEN v_existing.is_locked OR v_exam_started THEN 'assignment_override_reassigned'
        ELSE 'assignment_reassigned'
      END,
      'student_assignments',
      v_saved.id,
      jsonb_build_object(
        'exam_schedule_id', p_exam_schedule_id,
        'roll_number', v_student.roll_number,
        'student_name', v_student.full_name,
        'quiz_set_title', v_old_set_title
      ),
      jsonb_build_object(
        'exam_schedule_id', p_exam_schedule_id,
        'roll_number', v_student.roll_number,
        'student_name', v_student.full_name,
        'quiz_set_title', v_quiz_set.title
      ),
      COALESCE(v_clean_reason, 'Reassigned question paper before exam start')
    );

    RETURN v_saved;
  END IF;

  -- New assignment after exam start also requires audited admin override
  IF v_exam_started THEN
    IF NOT public.is_admin() THEN
      RAISE EXCEPTION 'Examination has already started. Only an administrator can issue a late assignment.';
    END IF;
    IF NOT COALESCE(p_override_locked, false) OR v_clean_reason IS NULL THEN
      RAISE EXCEPTION 'Examination has started. Adding a late assignment requires audited override confirmation and a reason.';
    END IF;
  END IF;

  INSERT INTO public.student_assignments (
    exam_schedule_id,
    student_id,
    quiz_set_id,
    assigned_by,
    assigned_at,
    is_locked,
    reassignment_reason
  )
  VALUES (
    p_exam_schedule_id,
    p_student_id,
    p_quiz_set_id,
    auth.uid(),
    now(),
    false,
    v_clean_reason
  )
  RETURNING * INTO v_saved;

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
    public.current_user_role(),
    'assignment_created',
    'student_assignments',
    v_saved.id,
    jsonb_build_object(
      'exam_schedule_id', p_exam_schedule_id,
      'roll_number', v_student.roll_number,
      'student_name', v_student.full_name,
      'quiz_set_title', v_quiz_set.title
    ),
    COALESCE(v_clean_reason, 'Assigned ' || v_quiz_set.title)
  );

  RETURN v_saved;
END;
$$;

-- ----------------------------------------------------------------------------
-- 4. Bulk assignment RPC (atomic batch assignment across multiple students)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_bulk_assign_papers(
  p_exam_schedule_id uuid,
  p_assignments jsonb,
  p_override_locked boolean DEFAULT false,
  p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_item jsonb;
  v_count integer := 0;
BEGIN
  IF NOT public.is_staff() THEN
    RAISE EXCEPTION 'Unauthorized: staff access required.';
  END IF;

  IF p_assignments IS NULL OR jsonb_typeof(p_assignments) <> 'array' OR jsonb_array_length(p_assignments) = 0 THEN
    RAISE EXCEPTION 'Please select at least one student to assign.';
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_assignments)
  LOOP
    PERFORM public.admin_assign_student_paper(
      p_exam_schedule_id,
      (v_item ->> 'student_id')::uuid,
      (v_item ->> 'quiz_set_id')::uuid,
      p_override_locked,
      p_reason
    );
    v_count := v_count + 1;
  END LOOP;

  RETURN jsonb_build_object('assigned_count', v_count);
END;
$$;

-- ----------------------------------------------------------------------------
-- 5. Assignment History feed (Staff only)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_get_assignment_history(
  p_exam_schedule_id uuid DEFAULT NULL
)
RETURNS TABLE (
  id uuid,
  action text,
  actor_role text,
  roll_number text,
  student_name text,
  previous_set text,
  assigned_set text,
  reason text,
  created_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_staff() THEN
    RAISE EXCEPTION 'Unauthorized: staff access required.';
  END IF;

  RETURN QUERY
  SELECT
    al.id,
    al.action,
    al.actor_role,
    al.new_values ->> 'roll_number' AS roll_number,
    al.new_values ->> 'student_name' AS student_name,
    al.old_values ->> 'quiz_set_title' AS previous_set,
    al.new_values ->> 'quiz_set_title' AS assigned_set,
    al.reason,
    al.created_at
  FROM public.audit_logs al
  WHERE al.target_table = 'student_assignments'
    AND (
      p_exam_schedule_id IS NULL
      OR (al.new_values ->> 'exam_schedule_id') = p_exam_schedule_id::text
    )
  ORDER BY al.created_at DESC
  LIMIT 100;
END;
$$;

-- ----------------------------------------------------------------------------
-- 6. Student-facing RPC: returns ONLY the calling student's assigned exams
--    Never exposes questions, correct answers, or other students' assignments.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.student_get_assigned_examinations()
RETURNS TABLE (
  assignment_id uuid,
  exam_schedule_id uuid,
  exam_title text,
  exam_description text,
  quiz_set_title text,
  exam_date date,
  starts_at timestamptz,
  ends_at timestamptz,
  duration_minutes integer,
  total_questions integer,
  total_marks numeric,
  max_attempts integer,
  attempts_used bigint,
  latest_attempt_id uuid,
  latest_attempt_status text,
  latest_submitted_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_student_id uuid := public.current_student_id();
BEGIN
  IF v_student_id IS NULL OR NOT public.is_approved_student() THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    sa.id AS assignment_id,
    es.id AS exam_schedule_id,
    es.title AS exam_title,
    es.description AS exam_description,
    qs.title AS quiz_set_title,
    es.exam_date,
    es.starts_at,
    es.ends_at,
    es.duration_minutes,
    es.total_questions,
    es.total_marks,
    sa.max_attempts,
    count(qa.id) AS attempts_used,
    (
      SELECT qa2.id
      FROM public.quiz_attempts qa2
      WHERE qa2.assignment_id = sa.id
      ORDER BY qa2.attempt_number DESC
      LIMIT 1
    ) AS latest_attempt_id,
    (
      SELECT qa2.status
      FROM public.quiz_attempts qa2
      WHERE qa2.assignment_id = sa.id
      ORDER BY qa2.attempt_number DESC
      LIMIT 1
    ) AS latest_attempt_status,
    (
      SELECT qa2.submitted_at
      FROM public.quiz_attempts qa2
      WHERE qa2.assignment_id = sa.id
      ORDER BY qa2.attempt_number DESC
      LIMIT 1
    ) AS latest_submitted_at
  FROM public.student_assignments sa
  JOIN public.exam_schedules es ON es.id = sa.exam_schedule_id
  JOIN public.quiz_sets qs ON qs.id = sa.quiz_set_id
  LEFT JOIN public.quiz_attempts qa ON qa.assignment_id = sa.id
  WHERE sa.student_id = v_student_id
    AND es.is_available = true
  GROUP BY sa.id, es.id, qs.title
  ORDER BY es.exam_date ASC, es.starts_at ASC;
END;
$$;

GRANT EXECUTE ON FUNCTION public.admin_list_exam_schedules() TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_create_exam_schedule(text, text, uuid, date, timestamptz, timestamptz, integer, integer, numeric, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_toggle_exam_availability(uuid, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_get_exam_assignments(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_assign_student_paper(uuid, uuid, uuid, boolean, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_bulk_assign_papers(uuid, jsonb, boolean, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_get_assignment_history(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.student_get_assigned_examinations() TO authenticated;
