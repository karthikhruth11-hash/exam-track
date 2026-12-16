-- ============================================================================
-- Phase 10 Migration 010: Admin & Student Dashboards, Summaries & Quiz History
-- Student Progress Tracking and Online Examination Management System
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Staff: Live dashboard snapshot (question bank readiness + exam breakdown)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_get_dashboard_snapshot()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sets jsonb := '[]'::jsonb;
  v_exams jsonb := '[]'::jsonb;
BEGIN
  IF NOT public.is_staff() THEN
    RAISE EXCEPTION 'Unauthorized: staff access required.';
  END IF;

  -- Close any expired attempts across all schedules and evaluate submitted attempts first
  UPDATE public.quiz_attempts
  SET
    status = 'auto_submitted',
    submitted_at = deadline_at
  WHERE status = 'in_progress'
    AND deadline_at < now();

  PERFORM public.admin_evaluate_submitted_attempts(NULL);

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', qs.id,
        'code', qs.code,
        'title', qs.title,
        'is_active', qs.is_active,
        'target_questions', qs.total_questions,
        'active_questions', (
          SELECT count(*)
          FROM public.questions q
          WHERE q.quiz_set_id = qs.id
            AND q.is_active = true
        )
      )
      ORDER BY qs.code ASC
    ),
    '[]'::jsonb
  )
  INTO v_sets
  FROM public.quiz_sets qs;

  SELECT COALESCE(
    jsonb_agg(row_data ORDER BY starts_at DESC),
    '[]'::jsonb
  )
  INTO v_exams
  FROM (
    SELECT
      es.starts_at,
      jsonb_build_object(
        'id', es.id,
        'title', es.title,
        'exam_date', es.exam_date,
        'starts_at', es.starts_at,
        'ends_at', es.ends_at,
        'duration_minutes', es.duration_minutes,
        'is_available', es.is_available,
        'assigned_count', (
          SELECT count(*) FROM public.student_assignments sa WHERE sa.exam_schedule_id = es.id
        ),
        'in_progress_count', (
          SELECT count(*)
          FROM public.quiz_attempts qa
          WHERE qa.exam_schedule_id = es.id AND qa.status = 'in_progress'
        ),
        'submitted_count', (
          SELECT count(*)
          FROM public.quiz_attempts qa
          WHERE qa.exam_schedule_id = es.id AND qa.status IN ('submitted', 'auto_submitted')
        ),
        'pending_results_count', (
          SELECT count(*)
          FROM public.exam_results er
          WHERE er.exam_schedule_id = es.id
            AND er.result_status IN ('submitted', 'awaiting_verification', 'approved')
        ),
        'published_results_count', (
          SELECT count(*)
          FROM public.exam_results er
          WHERE er.exam_schedule_id = es.id AND er.result_status = 'published'
        )
      ) AS row_data
    FROM public.exam_schedules es
    ORDER BY es.starts_at DESC
    LIMIT 6
  ) recent;

  RETURN jsonb_build_object(
    'quiz_sets', v_sets,
    'recent_exams', v_exams
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 2. Staff: Individual student examination & attempt history (Student Details modal)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_get_student_exam_history(
  p_student_id uuid
)
RETURNS TABLE (
  assignment_id uuid,
  exam_schedule_id uuid,
  exam_title text,
  exam_date date,
  starts_at timestamptz,
  ends_at timestamptz,
  duration_minutes integer,
  quiz_set_title text,
  attempt_id uuid,
  attempt_number integer,
  attempt_status text,
  started_at timestamptz,
  submitted_at timestamptz,
  marks_obtained numeric,
  total_marks numeric,
  percentage numeric,
  result_status text,
  published_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_staff() THEN
    RAISE EXCEPTION 'Unauthorized: staff access required.';
  END IF;

  RETURN QUERY
  SELECT
    sa.id AS assignment_id,
    es.id AS exam_schedule_id,
    es.title AS exam_title,
    es.exam_date,
    es.starts_at,
    es.ends_at,
    es.duration_minutes,
    qs.title AS quiz_set_title,
    qa.id AS attempt_id,
    qa.attempt_number,
    COALESCE(qa.status, 'not_started') AS attempt_status,
    qa.started_at,
    qa.submitted_at,
    er.marks_obtained,
    COALESCE(er.total_marks, es.total_marks) AS total_marks,
    er.percentage,
    CASE
      WHEN er.id IS NOT NULL THEN er.result_status
      WHEN qa.status IN ('submitted', 'auto_submitted') THEN 'submitted'
      ELSE 'not_submitted'
    END AS result_status,
    er.published_at
  FROM public.student_assignments sa
  JOIN public.exam_schedules es ON es.id = sa.exam_schedule_id
  JOIN public.quiz_sets qs ON qs.id = sa.quiz_set_id
  LEFT JOIN public.quiz_attempts qa ON qa.assignment_id = sa.id
  LEFT JOIN public.exam_results er ON er.attempt_id = qa.id
  WHERE sa.student_id = p_student_id
  ORDER BY es.exam_date DESC, es.starts_at DESC, COALESCE(qa.attempt_number, 0) DESC;
END;
$$;

-- ----------------------------------------------------------------------------
-- 3. Student: Complete quiz history across assigned exams & attempts
--    SECURITY: Never exposes un-published marks, counts, or review status differences
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.student_get_quiz_history()
RETURNS TABLE (
  history_key text,
  assignment_id uuid,
  exam_schedule_id uuid,
  exam_title text,
  exam_date date,
  starts_at timestamptz,
  ends_at timestamptz,
  duration_minutes integer,
  is_available boolean,
  quiz_set_title text,
  attempt_id uuid,
  attempt_number integer,
  attempt_status text,
  started_at timestamptz,
  submitted_at timestamptz,
  student_result_state text,
  marks_obtained numeric,
  total_marks numeric,
  percentage numeric,
  published_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_student_id uuid := public.current_student_id();
BEGIN
  IF v_student_id IS NULL OR NOT public.is_approved_student() THEN
    RETURN;
  END IF;

  -- Close any expired attempt belonging strictly to the signed-in student
  UPDATE public.quiz_attempts
  SET
    status = 'auto_submitted',
    submitted_at = deadline_at
  WHERE student_id = v_student_id
    AND status = 'in_progress'
    AND now() > deadline_at;

  RETURN QUERY
  SELECT
    sa.id::text || ':' || COALESCE(qa.id::text, 'none') AS history_key,
    sa.id AS assignment_id,
    es.id AS exam_schedule_id,
    es.title AS exam_title,
    es.exam_date,
    es.starts_at,
    es.ends_at,
    es.duration_minutes,
    es.is_available,
    qs.title AS quiz_set_title,
    qa.id AS attempt_id,
    qa.attempt_number,
    COALESCE(qa.status, 'not_started') AS attempt_status,
    qa.started_at,
    qa.submitted_at,
    CASE
      WHEN er.result_status = 'published' THEN 'published'
      WHEN qa.status IN ('submitted', 'auto_submitted') THEN 'pending_publication'
      WHEN qa.status = 'in_progress' THEN 'in_progress'
      WHEN qa.status = 'expired' THEN 'expired'
      ELSE 'not_started'
    END AS student_result_state,
    CASE
      WHEN er.result_status = 'published' THEN er.marks_obtained
      ELSE NULL
    END AS marks_obtained,
    es.total_marks,
    CASE
      WHEN er.result_status = 'published' THEN er.percentage
      ELSE NULL
    END AS percentage,
    CASE
      WHEN er.result_status = 'published' THEN er.published_at
      ELSE NULL
    END AS published_at
  FROM public.student_assignments sa
  JOIN public.exam_schedules es ON es.id = sa.exam_schedule_id
  JOIN public.quiz_sets qs ON qs.id = sa.quiz_set_id
  LEFT JOIN public.quiz_attempts qa ON qa.assignment_id = sa.id
  LEFT JOIN public.exam_results er ON er.attempt_id = qa.id
  WHERE sa.student_id = v_student_id
    AND (es.is_available = true OR qa.id IS NOT NULL)
  ORDER BY COALESCE(qa.submitted_at, qa.started_at, es.starts_at) DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_get_dashboard_snapshot() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_get_student_exam_history(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.student_get_quiz_history() FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.admin_get_dashboard_snapshot() TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_get_student_exam_history(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.student_get_quiz_history() TO authenticated;
