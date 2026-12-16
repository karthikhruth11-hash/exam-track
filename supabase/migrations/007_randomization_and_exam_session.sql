-- ============================================================================
-- Phase 7 Migration 007: Server-Side Randomization & Online Examination Session
-- Student Progress Tracking and Online Examination Management System
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Helper: Build sanitized exam payload for an attempt (NEVER includes answers)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.build_sanitized_exam_payload(
  p_attempt_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_attempt public.quiz_attempts%ROWTYPE;
  v_schedule public.exam_schedules%ROWTYPE;
  v_student public.students%ROWTYPE;
  v_quiz_set public.quiz_sets%ROWTYPE;
  v_questions jsonb := '[]'::jsonb;
  v_answers jsonb := '{}'::jsonb;
  v_elem jsonb;
  v_q public.questions%ROWTYPE;
  v_opts jsonb;
  v_labels text[] := ARRAY['A', 'B', 'C', 'D'];
  v_opt_key text;
  v_opt_text text;
  v_idx integer;
BEGIN
  SELECT * INTO v_attempt FROM public.quiz_attempts WHERE id = p_attempt_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Examination attempt not found.';
  END IF;

  SELECT * INTO v_schedule FROM public.exam_schedules WHERE id = v_attempt.exam_schedule_id;
  SELECT * INTO v_student FROM public.students WHERE id = v_attempt.student_id;
  SELECT * INTO v_quiz_set FROM public.quiz_sets WHERE id = v_attempt.quiz_set_id;

  -- Build ordered list of randomized questions with independently randomized option order
  -- NOTE: correct_option and explanation are strictly excluded.
  FOR v_elem IN
    SELECT value
    FROM jsonb_array_elements(v_attempt.question_order)
    ORDER BY (value ->> 'position')::integer ASC
  LOOP
    SELECT * INTO v_q
    FROM public.questions
    WHERE id = (v_elem ->> 'question_id')::uuid;

    IF FOUND THEN
      v_opts := '[]'::jsonb;
      FOR v_idx IN 1..4 LOOP
        v_opt_key := v_elem -> 'option_order' ->> (v_idx - 1);
        v_opt_text := CASE v_opt_key
          WHEN 'A' THEN v_q.option_a
          WHEN 'B' THEN v_q.option_b
          WHEN 'C' THEN v_q.option_c
          WHEN 'D' THEN v_q.option_d
          ELSE ''
        END;

        v_opts := v_opts || jsonb_build_array(
          jsonb_build_object(
            'display_label', v_labels[v_idx],
            'option_key', v_opt_key,
            'text', v_opt_text
          )
        );
      END LOOP;

      v_questions := v_questions || jsonb_build_array(
        jsonb_build_object(
          'position', (v_elem ->> 'position')::integer,
          'question_id', v_q.id,
          'question_text', v_q.question_text,
          'options', v_opts
        )
      );
    END IF;
  END LOOP;

  SELECT COALESCE(
    jsonb_object_agg(
      sa.question_id::text,
      jsonb_build_object(
        'selected_option', sa.selected_option,
        'is_marked_for_review', sa.is_marked_for_review,
        'answered_at', sa.answered_at
      )
    ),
    '{}'::jsonb
  )
  INTO v_answers
  FROM public.student_answers sa
  WHERE sa.attempt_id = v_attempt.id;

  RETURN jsonb_build_object(
    'attempt_id', v_attempt.id,
    'assignment_id', v_attempt.assignment_id,
    'attempt_number', v_attempt.attempt_number,
    'status', v_attempt.status,
    'started_at', v_attempt.started_at,
    'deadline_at', v_attempt.deadline_at,
    'submitted_at', v_attempt.submitted_at,
    'server_now', now(),
    'exam_title', v_schedule.title,
    'exam_description', v_schedule.description,
    'duration_minutes', v_schedule.duration_minutes,
    'total_questions', jsonb_array_length(v_questions),
    'total_marks', v_schedule.total_marks,
    'quiz_set_title', v_quiz_set.title,
    'student_name', v_student.full_name,
    'roll_number', v_student.roll_number,
    'questions', v_questions,
    'answers', v_answers
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 1. Start or resume an assigned examination attempt with server randomization
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.student_start_or_resume_exam(
  p_assignment_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_student_id uuid := public.current_student_id();
  v_assignment public.student_assignments%ROWTYPE;
  v_schedule public.exam_schedules%ROWTYPE;
  v_quiz_set public.quiz_sets%ROWTYPE;
  v_existing_attempt public.quiz_attempts%ROWTYPE;
  v_attempts_used integer := 0;
  v_active_questions uuid[];
  v_q_id uuid;
  v_pos integer := 0;
  v_opt_order jsonb;
  v_question_order jsonb := '[]'::jsonb;
  v_started_at timestamptz;
  v_deadline_at timestamptz;
  v_new_attempt_id uuid;
BEGIN
  IF v_student_id IS NULL OR NOT public.is_approved_student() THEN
    RAISE EXCEPTION 'Unauthorized: only approved students may start an examination.';
  END IF;

  -- Lock assignment row to prevent duplicate concurrent attempt creation
  SELECT *
  INTO v_assignment
  FROM public.student_assignments
  WHERE id = p_assignment_id
    AND student_id = v_student_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Examination assignment not found for your account.';
  END IF;

  SELECT * INTO v_schedule FROM public.exam_schedules WHERE id = v_assignment.exam_schedule_id;
  IF NOT FOUND OR NOT v_schedule.is_available THEN
    RAISE EXCEPTION 'This examination is not currently available.';
  END IF;

  SELECT * INTO v_quiz_set FROM public.quiz_sets WHERE id = v_assignment.quiz_set_id;
  IF NOT FOUND OR NOT v_quiz_set.is_active THEN
    RAISE EXCEPTION 'Your assigned question paper is currently inactive.';
  END IF;

  -- Check for an existing active in_progress attempt first (supports refresh/reconnect)
  SELECT *
  INTO v_existing_attempt
  FROM public.quiz_attempts
  WHERE assignment_id = v_assignment.id
    AND status = 'in_progress'
  ORDER BY attempt_number DESC
  LIMIT 1
  FOR UPDATE;

  IF FOUND THEN
    IF now() <= v_existing_attempt.deadline_at THEN
      RETURN public.build_sanitized_exam_payload(v_existing_attempt.id);
    END IF;

    -- Deadline passed while disconnected: finalize attempt cleanly
    UPDATE public.quiz_attempts
    SET
      status = 'auto_submitted',
      submitted_at = v_existing_attempt.deadline_at
    WHERE id = v_existing_attempt.id;

    RETURN public.build_sanitized_exam_payload(v_existing_attempt.id);
  END IF;

  -- Verify attempt allowance and exam window before starting a new attempt
  SELECT count(*)
  INTO v_attempts_used
  FROM public.quiz_attempts
  WHERE assignment_id = v_assignment.id;

  IF v_attempts_used >= v_assignment.max_attempts THEN
    RAISE EXCEPTION 'You have already completed this examination. Re-attempt requires administrator authorization.';
  END IF;

  IF now() < v_schedule.starts_at THEN
    RAISE EXCEPTION 'This examination has not started yet. Start time: %.', v_schedule.starts_at;
  END IF;

  IF now() > v_schedule.ends_at THEN
    RAISE EXCEPTION 'The examination window has closed.';
  END IF;

  -- Select randomized unique questions from the student's assigned set
  SELECT array_agg(sub.id)
  INTO v_active_questions
  FROM (
    SELECT q.id
    FROM public.questions q
    WHERE q.quiz_set_id = v_assignment.quiz_set_id
      AND q.is_active = true
    ORDER BY gen_random_uuid()
    LIMIT v_schedule.total_questions
  ) sub;

  IF v_active_questions IS NULL OR array_length(v_active_questions, 1) < v_schedule.total_questions THEN
    RAISE EXCEPTION 'Assigned paper "%" has % active questions, but % are required. Contact your administrator.',
      v_quiz_set.title,
      COALESCE(array_length(v_active_questions, 1), 0),
      v_schedule.total_questions;
  END IF;

  -- Independently randomize the 4 options (A, B, C, D) for every single question
  FOREACH v_q_id IN ARRAY v_active_questions LOOP
    v_pos := v_pos + 1;
    SELECT jsonb_agg(opt ORDER BY gen_random_uuid())
    INTO v_opt_order
    FROM unnest(ARRAY['A', 'B', 'C', 'D']) AS opt;

    v_question_order := v_question_order || jsonb_build_array(
      jsonb_build_object(
        'position', v_pos,
        'question_id', v_q_id,
        'option_order', v_opt_order
      )
    );
  END LOOP;

  v_started_at := now();
  v_deadline_at := LEAST(
    v_started_at + make_interval(mins => v_schedule.duration_minutes),
    v_schedule.ends_at
  );

  INSERT INTO public.quiz_attempts (
    assignment_id,
    exam_schedule_id,
    student_id,
    quiz_set_id,
    attempt_number,
    status,
    question_order,
    started_at,
    deadline_at,
    last_saved_at
  )
  VALUES (
    v_assignment.id,
    v_schedule.id,
    v_student_id,
    v_assignment.quiz_set_id,
    v_attempts_used + 1,
    'in_progress',
    v_question_order,
    v_started_at,
    v_deadline_at,
    v_started_at
  )
  RETURNING id INTO v_new_attempt_id;

  -- Lock the assignment once an attempt starts
  UPDATE public.student_assignments
  SET is_locked = true
  WHERE id = v_assignment.id AND is_locked = false;

  RETURN public.build_sanitized_exam_payload(v_new_attempt_id);
END;
$$;

-- ----------------------------------------------------------------------------
-- 2. Save or clear a student answer / review flag during an active attempt
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.student_save_answer(
  p_attempt_id uuid,
  p_question_id uuid,
  p_selected_option text DEFAULT NULL,
  p_is_marked_for_review boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_student_id uuid := public.current_student_id();
  v_attempt public.quiz_attempts%ROWTYPE;
  v_clean_option text := NULLIF(upper(trim(COALESCE(p_selected_option, ''))), '');
  v_valid_question boolean := false;
BEGIN
  IF v_student_id IS NULL OR NOT public.is_approved_student() THEN
    RAISE EXCEPTION 'Unauthorized: approved student session required.';
  END IF;

  IF v_clean_option IS NOT NULL AND v_clean_option NOT IN ('A', 'B', 'C', 'D') THEN
    RAISE EXCEPTION 'Invalid option selected.';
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
    RAISE EXCEPTION 'This examination has already been submitted and cannot be modified.';
  END IF;

  IF now() > v_attempt.deadline_at THEN
    UPDATE public.quiz_attempts
    SET
      status = 'auto_submitted',
      submitted_at = v_attempt.deadline_at
    WHERE id = v_attempt.id;
    RAISE EXCEPTION 'Examination time has expired. Your attempt has been locked.';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM jsonb_array_elements(v_attempt.question_order) AS elem
    WHERE (elem ->> 'question_id')::uuid = p_question_id
  ) INTO v_valid_question;

  IF NOT v_valid_question THEN
    RAISE EXCEPTION 'Question does not belong to this attempt.';
  END IF;

  INSERT INTO public.student_answers (
    attempt_id,
    question_id,
    selected_option,
    is_marked_for_review,
    answered_at
  )
  VALUES (
    v_attempt.id,
    p_question_id,
    v_clean_option,
    COALESCE(p_is_marked_for_review, false),
    now()
  )
  ON CONFLICT (attempt_id, question_id)
  DO UPDATE SET
    selected_option = EXCLUDED.selected_option,
    is_marked_for_review = EXCLUDED.is_marked_for_review,
    answered_at = now(),
    updated_at = now();

  UPDATE public.quiz_attempts
  SET last_saved_at = now()
  WHERE id = v_attempt.id;

  RETURN jsonb_build_object(
    'saved', true,
    'question_id', p_question_id,
    'selected_option', v_clean_option,
    'is_marked_for_review', COALESCE(p_is_marked_for_review, false),
    'saved_at', now(),
    'server_now', now()
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 3. Finalize and submit an active examination attempt (prevents duplicates)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.student_submit_exam_attempt(
  p_attempt_id uuid,
  p_is_auto_submit boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_student_id uuid := public.current_student_id();
  v_attempt public.quiz_attempts%ROWTYPE;
  v_final_status text;
  v_final_time timestamptz;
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
      'attempt_id', v_attempt.id,
      'status', v_attempt.status,
      'submitted_at', v_attempt.submitted_at,
      'already_submitted', true
    );
  END IF;

  IF now() > v_attempt.deadline_at OR COALESCE(p_is_auto_submit, false) THEN
    v_final_status := CASE WHEN now() > v_attempt.deadline_at OR p_is_auto_submit THEN 'auto_submitted' ELSE 'submitted' END;
    v_final_time := LEAST(now(), v_attempt.deadline_at);
  ELSE
    v_final_status := 'submitted';
    v_final_time := now();
  END IF;

  UPDATE public.quiz_attempts
  SET
    status = v_final_status,
    submitted_at = v_final_time,
    last_saved_at = now()
  WHERE id = v_attempt.id;

  RETURN jsonb_build_object(
    'attempt_id', v_attempt.id,
    'status', v_final_status,
    'submitted_at', v_final_time,
    'already_submitted', false
  );
END;
$$;

REVOKE ALL ON FUNCTION public.build_sanitized_exam_payload(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.student_start_or_resume_exam(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.student_save_answer(uuid, uuid, text, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.student_submit_exam_attempt(uuid, boolean) TO authenticated;
