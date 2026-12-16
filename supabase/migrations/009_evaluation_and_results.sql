-- ============================================================================
-- Phase 9 Migration 009: Automatic Evaluation, Result Verification & Publication
-- Student Progress Tracking and Online Examination Management System
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Internal backend evaluator: grades a submitted attempt into exam_results
--    Stores result as 'awaiting_verification' (hidden from students until published)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.evaluate_quiz_attempt_internal(
  p_attempt_id uuid
)
RETURNS public.exam_results
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_attempt public.quiz_attempts%ROWTYPE;
  v_schedule public.exam_schedules%ROWTYPE;
  v_existing public.exam_results%ROWTYPE;
  v_inserted public.exam_results%ROWTYPE;
  v_total_questions integer := 0;
  v_correct_count integer := 0;
  v_unanswered_count integer := 0;
  v_incorrect_count integer := 0;
  v_marks numeric(6, 2) := 0;
  v_percentage numeric(5, 2) := 0;
BEGIN
  SELECT * INTO v_attempt FROM public.quiz_attempts WHERE id = p_attempt_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Attempt not found for evaluation.';
  END IF;

  IF v_attempt.status NOT IN ('submitted', 'auto_submitted') THEN
    RAISE EXCEPTION 'Only submitted attempts can be evaluated.';
  END IF;

  -- Do not overwrite existing evaluated/corrected results
  SELECT * INTO v_existing FROM public.exam_results WHERE attempt_id = p_attempt_id;
  IF FOUND THEN
    RETURN v_existing;
  END IF;

  SELECT * INTO v_schedule FROM public.exam_schedules WHERE id = v_attempt.exam_schedule_id;

  SELECT
    count(*)::integer,
    count(*) FILTER (
      WHERE sa.selected_option IS NOT NULL
        AND upper(trim(sa.selected_option)) = q.correct_option
    )::integer,
    count(*) FILTER (WHERE sa.selected_option IS NULL)::integer
  INTO v_total_questions, v_correct_count, v_unanswered_count
  FROM jsonb_array_elements(v_attempt.question_order) AS elem
  JOIN public.questions q ON q.id = (elem ->> 'question_id')::uuid
  LEFT JOIN public.student_answers sa
    ON sa.attempt_id = v_attempt.id
   AND sa.question_id = q.id;

  IF v_total_questions <= 0 THEN
    v_total_questions := GREATEST(1, v_schedule.total_questions);
  END IF;

  v_incorrect_count := GREATEST(0, v_total_questions - v_correct_count - v_unanswered_count);
  v_marks := ROUND((v_correct_count::numeric / v_total_questions::numeric) * v_schedule.total_marks, 2);
  v_percentage := ROUND((v_correct_count::numeric / v_total_questions::numeric) * 100, 2);

  INSERT INTO public.exam_results (
    attempt_id,
    assignment_id,
    exam_schedule_id,
    student_id,
    quiz_set_id,
    total_questions,
    correct_count,
    incorrect_count,
    unanswered_count,
    marks_obtained,
    total_marks,
    percentage,
    result_status,
    submitted_at,
    evaluated_at
  )
  VALUES (
    v_attempt.id,
    v_attempt.assignment_id,
    v_attempt.exam_schedule_id,
    v_attempt.student_id,
    v_attempt.quiz_set_id,
    v_total_questions,
    v_correct_count,
    v_incorrect_count,
    v_unanswered_count,
    v_marks,
    v_schedule.total_marks,
    v_percentage,
    'awaiting_verification',
    COALESCE(v_attempt.submitted_at, now()),
    now()
  )
  ON CONFLICT (attempt_id) DO NOTHING
  RETURNING * INTO v_inserted;

  IF NOT FOUND THEN
    SELECT * INTO v_inserted FROM public.exam_results WHERE attempt_id = p_attempt_id;
  END IF;

  RETURN v_inserted;
END;
$$;

-- Trigger: Automatically evaluate whenever an attempt transitions to submitted/auto_submitted
CREATE OR REPLACE FUNCTION public.trg_fn_evaluate_attempt_on_submit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.status IN ('submitted', 'auto_submitted')
     AND (TG_OP = 'INSERT' OR OLD.status = 'in_progress') THEN
    PERFORM public.evaluate_quiz_attempt_internal(NEW.id);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_auto_evaluate_on_submit ON public.quiz_attempts;
CREATE TRIGGER trg_auto_evaluate_on_submit
  AFTER INSERT OR UPDATE OF status ON public.quiz_attempts
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_fn_evaluate_attempt_on_submit();

-- ----------------------------------------------------------------------------
-- 2. Evaluate any previously submitted attempts (e.g. from Phases 7-8)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_evaluate_submitted_attempts(
  p_exam_schedule_id uuid DEFAULT NULL
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_attempt_id uuid;
  v_count integer := 0;
BEGIN
  IF NOT public.is_staff() THEN
    RAISE EXCEPTION 'Unauthorized: staff access required.';
  END IF;

  FOR v_attempt_id IN
    SELECT qa.id
    FROM public.quiz_attempts qa
    LEFT JOIN public.exam_results er ON er.attempt_id = qa.id
    WHERE qa.status IN ('submitted', 'auto_submitted')
      AND er.id IS NULL
      AND (p_exam_schedule_id IS NULL OR qa.exam_schedule_id = p_exam_schedule_id)
  LOOP
    PERFORM public.evaluate_quiz_attempt_internal(v_attempt_id);
    v_count := v_count + 1;
  END LOOP;

  RETURN v_count;
END;
$$;

-- ----------------------------------------------------------------------------
-- 3. Staff: List all assigned students and evaluated results for an exam
-- ----------------------------------------------------------------------------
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
SET search_path = public, auth
AS $$
BEGIN
  IF NOT public.is_staff() THEN
    RAISE EXCEPTION 'Unauthorized: staff access required.';
  END IF;

  -- Close expired timers and ensure all submitted attempts are evaluated first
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
  LEFT JOIN auth.users vu ON vu.id = er.verified_by
  LEFT JOIN auth.users pu ON pu.id = er.published_by
  WHERE sa.exam_schedule_id = p_exam_schedule_id
  ORDER BY s.roll_number ASC;
END;
$$;

-- ----------------------------------------------------------------------------
-- 4. Staff: Inspect question-by-question answers for a student's attempt
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_inspect_attempt_answers(
  p_attempt_id uuid
)
RETURNS TABLE (
  question_position integer,
  question_id uuid,
  question_text text,
  option_a text,
  option_b text,
  option_c text,
  option_d text,
  correct_option text,
  selected_option text,
  is_correct boolean,
  is_marked_for_review boolean,
  explanation text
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
    (elem ->> 'position')::integer AS question_position,
    q.id AS question_id,
    q.question_text,
    q.option_a,
    q.option_b,
    q.option_c,
    q.option_d,
    q.correct_option,
    sa.selected_option,
    COALESCE(sa.selected_option = q.correct_option, false) AS is_correct,
    COALESCE(sa.is_marked_for_review, false) AS is_marked_for_review,
    q.explanation
  FROM public.quiz_attempts qa
  CROSS JOIN LATERAL jsonb_array_elements(qa.question_order) AS elem
  JOIN public.questions q ON q.id = (elem ->> 'question_id')::uuid
  LEFT JOIN public.student_answers sa
    ON sa.attempt_id = qa.id
   AND sa.question_id = q.id
  WHERE qa.id = p_attempt_id
  ORDER BY (elem ->> 'position')::integer ASC;
END;
$$;

-- ----------------------------------------------------------------------------
-- 5. Staff: Approve, Publish, or Unpublish results (Individual or Bulk)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_update_result_publication(
  p_result_ids uuid[],
  p_action text,
  p_notes text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_clean_action text := lower(trim(COALESCE(p_action, '')));
  v_clean_notes text := NULLIF(trim(COALESCE(p_notes, '')), '');
  v_res_id uuid;
  v_existing public.exam_results%ROWTYPE;
  v_new_status text;
  v_updated_count integer := 0;
BEGIN
  IF NOT public.is_staff() THEN
    RAISE EXCEPTION 'Unauthorized: staff access required.';
  END IF;

  IF v_clean_action NOT IN ('approve', 'publish', 'unpublish') THEN
    RAISE EXCEPTION 'Invalid action %. Must be approve, publish, or unpublish.', p_action;
  END IF;

  IF p_result_ids IS NULL OR array_length(p_result_ids, 1) IS NULL THEN
    RAISE EXCEPTION 'Please select at least one evaluated result.';
  END IF;

  v_new_status := CASE v_clean_action
    WHEN 'approve' THEN 'approved'
    WHEN 'publish' THEN 'published'
    ELSE 'approved'
  END;

  FOREACH v_res_id IN ARRAY p_result_ids LOOP
    SELECT * INTO v_existing FROM public.exam_results WHERE id = v_res_id FOR UPDATE;
    IF NOT FOUND THEN
      CONTINUE;
    END IF;

    UPDATE public.exam_results
    SET
      result_status = v_new_status,
      verified_by = CASE
        WHEN v_clean_action IN ('approve', 'publish') THEN COALESCE(verified_by, auth.uid())
        ELSE verified_by
      END,
      verified_at = CASE
        WHEN v_clean_action IN ('approve', 'publish') THEN COALESCE(verified_at, now())
        ELSE verified_at
      END,
      published_by = CASE
        WHEN v_clean_action = 'publish' THEN auth.uid()
        WHEN v_clean_action = 'unpublish' THEN NULL
        ELSE published_by
      END,
      published_at = CASE
        WHEN v_clean_action = 'publish' THEN now()
        WHEN v_clean_action = 'unpublish' THEN NULL
        ELSE published_at
      END
    WHERE id = v_res_id;

    INSERT INTO public.result_publications (
      exam_result_id,
      exam_schedule_id,
      action,
      previous_status,
      new_status,
      previous_marks,
      new_marks,
      notes,
      acted_by
    )
    VALUES (
      v_existing.id,
      v_existing.exam_schedule_id,
      CASE v_clean_action
        WHEN 'approve' THEN 'approved'
        WHEN 'publish' THEN 'published'
        ELSE 'unpublished'
      END,
      v_existing.result_status,
      v_new_status,
      v_existing.marks_obtained,
      v_existing.marks_obtained,
      COALESCE(v_clean_notes, 'Result ' || v_new_status),
      auth.uid()
    );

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
      'result_' || v_new_status,
      'exam_results',
      v_existing.id,
      jsonb_build_object('result_status', v_existing.result_status),
      jsonb_build_object('result_status', v_new_status),
      COALESCE(v_clean_notes, 'Result status changed to ' || v_new_status)
    );

    v_updated_count := v_updated_count + 1;
  END LOOP;

  RETURN jsonb_build_object('updated_count', v_updated_count, 'new_status', v_new_status);
END;
$$;

-- ----------------------------------------------------------------------------
-- 6. Staff: Audited mark correction (requires explicit written reason)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_correct_exam_result(
  p_exam_result_id uuid,
  p_new_marks numeric,
  p_reason text
)
RETURNS public.exam_results
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_existing public.exam_results%ROWTYPE;
  v_updated public.exam_results%ROWTYPE;
  v_clean_reason text := NULLIF(trim(COALESCE(p_reason, '')), '');
  v_new_percentage numeric(5, 2);
BEGIN
  IF NOT public.is_staff() THEN
    RAISE EXCEPTION 'Unauthorized: staff access required.';
  END IF;

  IF v_clean_reason IS NULL THEN
    RAISE EXCEPTION 'An audit reason is required to correct examination marks.';
  END IF;

  SELECT * INTO v_existing FROM public.exam_results WHERE id = p_exam_result_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Exam result record not found.';
  END IF;

  IF p_new_marks IS NULL OR p_new_marks < 0 OR p_new_marks > v_existing.total_marks THEN
    RAISE EXCEPTION 'Corrected marks must be between 0 and %.', v_existing.total_marks;
  END IF;

  v_new_percentage := ROUND((p_new_marks / v_existing.total_marks) * 100, 2);

  UPDATE public.exam_results
  SET
    marks_obtained = ROUND(p_new_marks, 2),
    percentage = v_new_percentage,
    correction_notes = v_clean_reason,
    verified_by = auth.uid(),
    verified_at = now()
  WHERE id = p_exam_result_id
  RETURNING * INTO v_updated;

  INSERT INTO public.result_publications (
    exam_result_id,
    exam_schedule_id,
    action,
    previous_status,
    new_status,
    previous_marks,
    new_marks,
    notes,
    acted_by
  )
  VALUES (
    v_existing.id,
    v_existing.exam_schedule_id,
    'corrected',
    v_existing.result_status,
    v_updated.result_status,
    v_existing.marks_obtained,
    v_updated.marks_obtained,
    v_clean_reason,
    auth.uid()
  );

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
    'result_corrected',
    'exam_results',
    v_existing.id,
    jsonb_build_object('marks_obtained', v_existing.marks_obtained, 'percentage', v_existing.percentage),
    jsonb_build_object('marks_obtained', v_updated.marks_obtained, 'percentage', v_updated.percentage),
    v_clean_reason
  );

  RETURN v_updated;
END;
$$;

-- ----------------------------------------------------------------------------
-- 7. Student: Fetch ONLY the student's own PUBLISHED results
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.student_get_published_results()
RETURNS TABLE (
  exam_result_id uuid,
  attempt_id uuid,
  exam_schedule_id uuid,
  exam_title text,
  exam_date date,
  quiz_set_title text,
  total_questions integer,
  correct_count integer,
  incorrect_count integer,
  unanswered_count integer,
  marks_obtained numeric,
  total_marks numeric,
  percentage numeric,
  submitted_at timestamptz,
  published_at timestamptz,
  correction_notes text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_student_id uuid := public.current_student_id();
BEGIN
  IF v_student_id IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    er.id AS exam_result_id,
    er.attempt_id,
    er.exam_schedule_id,
    es.title AS exam_title,
    es.exam_date,
    qs.title AS quiz_set_title,
    er.total_questions,
    er.correct_count,
    er.incorrect_count,
    er.unanswered_count,
    er.marks_obtained,
    er.total_marks,
    er.percentage,
    er.submitted_at,
    er.published_at,
    er.correction_notes
  FROM public.exam_results er
  JOIN public.exam_schedules es ON es.id = er.exam_schedule_id
  JOIN public.quiz_sets qs ON qs.id = er.quiz_set_id
  WHERE er.student_id = v_student_id
    AND er.result_status = 'published'
  ORDER BY er.published_at DESC, er.submitted_at DESC;
END;
$$;

-- Detailed breakdown strictly allowed ONLY after result_status = 'published'
CREATE OR REPLACE FUNCTION public.student_get_published_result_detail(
  p_exam_result_id uuid
)
RETURNS TABLE (
  question_position integer,
  question_text text,
  option_a text,
  option_b text,
  option_c text,
  option_d text,
  correct_option text,
  selected_option text,
  is_correct boolean,
  explanation text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_student_id uuid := public.current_student_id();
  v_result public.exam_results%ROWTYPE;
BEGIN
  IF v_student_id IS NULL THEN
    RAISE EXCEPTION 'Unauthorized.';
  END IF;

  SELECT *
  INTO v_result
  FROM public.exam_results
  WHERE id = p_exam_result_id
    AND student_id = v_student_id
    AND result_status = 'published';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Result is not published yet or does not belong to your account.';
  END IF;

  RETURN QUERY
  SELECT
    (elem ->> 'position')::integer AS question_position,
    q.question_text,
    q.option_a,
    q.option_b,
    q.option_c,
    q.option_d,
    q.correct_option,
    sa.selected_option,
    COALESCE(sa.selected_option = q.correct_option, false) AS is_correct,
    q.explanation
  FROM public.quiz_attempts qa
  CROSS JOIN LATERAL jsonb_array_elements(qa.question_order) AS elem
  JOIN public.questions q ON q.id = (elem ->> 'question_id')::uuid
  LEFT JOIN public.student_answers sa
    ON sa.attempt_id = qa.id
   AND sa.question_id = q.id
  WHERE qa.id = v_result.attempt_id
  ORDER BY (elem ->> 'position')::integer ASC;
END;
$$;

REVOKE ALL ON FUNCTION public.evaluate_quiz_attempt_internal(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_evaluate_submitted_attempts(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_get_exam_results(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_inspect_attempt_answers(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_update_result_publication(uuid[], text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_correct_exam_result(uuid, numeric, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.student_get_published_results() TO authenticated;
GRANT EXECUTE ON FUNCTION public.student_get_published_result_detail(uuid) TO authenticated;
