-- ============================================================================
-- Phase 5 Migration 005: Question Paper Creation, CSV Import & Management RPCs
-- Student Progress Tracking and Online Examination Management System
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. List all quiz sets with live active/total question counts (Staff only)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_get_quiz_sets_with_counts()
RETURNS TABLE (
  id uuid,
  code text,
  title text,
  description text,
  total_questions integer,
  is_active boolean,
  question_count bigint,
  active_question_count bigint,
  created_at timestamptz,
  updated_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_staff() THEN
    RAISE EXCEPTION 'Unauthorized: staff access required to view question sets.';
  END IF;

  RETURN QUERY
  SELECT
    qs.id,
    qs.code,
    qs.title,
    qs.description,
    qs.total_questions,
    qs.is_active,
    count(q.id) AS question_count,
    count(q.id) FILTER (WHERE q.is_active = true) AS active_question_count,
    qs.created_at,
    qs.updated_at
  FROM public.quiz_sets qs
  LEFT JOIN public.questions q ON q.quiz_set_id = qs.id
  GROUP BY qs.id
  ORDER BY qs.code ASC;
END;
$$;

-- ----------------------------------------------------------------------------
-- 2. Create a new question paper set (Staff only)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_create_quiz_set(
  p_code text,
  p_title text,
  p_description text DEFAULT NULL,
  p_total_questions integer DEFAULT 20
)
RETURNS public.quiz_sets
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_clean_code text := upper(regexp_replace(trim(COALESCE(p_code, '')), '\s+', '_', 'g'));
  v_clean_title text := trim(regexp_replace(COALESCE(p_title, ''), '\s+', ' ', 'g'));
  v_clean_desc text := NULLIF(trim(COALESCE(p_description, '')), '');
  v_created public.quiz_sets%ROWTYPE;
BEGIN
  IF NOT public.is_staff() THEN
    RAISE EXCEPTION 'Unauthorized: staff access required.';
  END IF;

  IF v_clean_code = '' OR v_clean_title = '' THEN
    RAISE EXCEPTION 'Question set code and title are required.';
  END IF;

  IF p_total_questions IS NULL OR p_total_questions < 1 OR p_total_questions > 200 THEN
    RAISE EXCEPTION 'Total questions must be between 1 and 200.';
  END IF;

  INSERT INTO public.quiz_sets (code, title, description, total_questions, is_active, created_by)
  VALUES (v_clean_code, v_clean_title, v_clean_desc, p_total_questions, true, auth.uid())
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
    'quiz_set_created',
    'quiz_sets',
    v_created.id,
    jsonb_build_object('code', v_created.code, 'title', v_created.title, 'total_questions', v_created.total_questions),
    'Created question paper set'
  );

  RETURN v_created;
END;
$$;

-- ----------------------------------------------------------------------------
-- 3. Activate or deactivate a question paper set (Staff only)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_toggle_quiz_set_active(
  p_quiz_set_id uuid,
  p_is_active boolean
)
RETURNS public.quiz_sets
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_existing public.quiz_sets%ROWTYPE;
  v_updated public.quiz_sets%ROWTYPE;
BEGIN
  IF NOT public.is_staff() THEN
    RAISE EXCEPTION 'Unauthorized: staff access required.';
  END IF;

  SELECT * INTO v_existing FROM public.quiz_sets WHERE id = p_quiz_set_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Question set not found.';
  END IF;

  UPDATE public.quiz_sets
  SET is_active = p_is_active
  WHERE id = p_quiz_set_id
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
    'quiz_set_status_changed',
    'quiz_sets',
    p_quiz_set_id,
    jsonb_build_object('is_active', v_existing.is_active),
    jsonb_build_object('is_active', v_updated.is_active, 'title', v_updated.title),
    CASE WHEN p_is_active THEN 'Activated question set' ELSE 'Deactivated question set' END
  );

  RETURN v_updated;
END;
$$;

-- ----------------------------------------------------------------------------
-- 4. Add or update an individual MCQ question (enforces set capacity limit)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_save_question(
  p_quiz_set_id uuid,
  p_question_id uuid DEFAULT NULL,
  p_question_number integer DEFAULT NULL,
  p_question_text text DEFAULT '',
  p_option_a text DEFAULT '',
  p_option_b text DEFAULT '',
  p_option_c text DEFAULT '',
  p_option_d text DEFAULT '',
  p_correct_option text DEFAULT '',
  p_explanation text DEFAULT NULL,
  p_is_active boolean DEFAULT true
)
RETURNS public.questions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_set public.quiz_sets%ROWTYPE;
  v_existing_count integer := 0;
  v_next_number integer;
  v_clean_correct text := upper(trim(COALESCE(p_correct_option, '')));
  v_saved public.questions%ROWTYPE;
BEGIN
  IF NOT public.is_staff() THEN
    RAISE EXCEPTION 'Unauthorized: staff access required.';
  END IF;

  SELECT * INTO v_set FROM public.quiz_sets WHERE id = p_quiz_set_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target question set not found.';
  END IF;

  IF trim(COALESCE(p_question_text, '')) = ''
     OR trim(COALESCE(p_option_a, '')) = ''
     OR trim(COALESCE(p_option_b, '')) = ''
     OR trim(COALESCE(p_option_c, '')) = ''
     OR trim(COALESCE(p_option_d, '')) = '' THEN
    RAISE EXCEPTION 'Question text and all four options (A, B, C, D) are required.';
  END IF;

  IF v_clean_correct NOT IN ('A', 'B', 'C', 'D') THEN
    RAISE EXCEPTION 'Correct answer must be A, B, C, or D.';
  END IF;

  IF p_question_id IS NULL THEN
    SELECT count(*) INTO v_existing_count FROM public.questions WHERE quiz_set_id = p_quiz_set_id;
    IF v_existing_count >= v_set.total_questions THEN
      RAISE EXCEPTION '% already contains %/% questions. Delete or edit an existing question first.',
        v_set.title, v_existing_count, v_set.total_questions;
    END IF;

    SELECT COALESCE(MAX(question_number), 0) + 1
    INTO v_next_number
    FROM public.questions
    WHERE quiz_set_id = p_quiz_set_id;

    INSERT INTO public.questions (
      quiz_set_id,
      question_number,
      question_text,
      option_a,
      option_b,
      option_c,
      option_d,
      correct_option,
      explanation,
      is_active,
      created_by
    )
    VALUES (
      p_quiz_set_id,
      COALESCE(p_question_number, v_next_number),
      trim(p_question_text),
      trim(p_option_a),
      trim(p_option_b),
      trim(p_option_c),
      trim(p_option_d),
      v_clean_correct,
      NULLIF(trim(COALESCE(p_explanation, '')), ''),
      COALESCE(p_is_active, true),
      auth.uid()
    )
    RETURNING * INTO v_saved;
  ELSE
    UPDATE public.questions
    SET
      question_number = COALESCE(p_question_number, question_number),
      question_text = trim(p_question_text),
      option_a = trim(p_option_a),
      option_b = trim(p_option_b),
      option_c = trim(p_option_c),
      option_d = trim(p_option_d),
      correct_option = v_clean_correct,
      explanation = NULLIF(trim(COALESCE(p_explanation, '')), ''),
      is_active = COALESCE(p_is_active, true)
    WHERE id = p_question_id
      AND quiz_set_id = p_quiz_set_id
    RETURNING * INTO v_saved;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Question not found in this question set.';
    END IF;
  END IF;

  RETURN v_saved;
END;
$$;

-- ----------------------------------------------------------------------------
-- 5. Atomic CSV bulk import into a question set (Staff only)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_bulk_import_questions(
  p_quiz_set_id uuid,
  p_questions jsonb,
  p_replace_existing boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_set public.quiz_sets%ROWTYPE;
  v_existing_count integer := 0;
  v_import_count integer := 0;
  v_has_answers boolean := false;
  v_item jsonb;
  v_idx integer := 0;
  v_next_num integer := 0;
  v_correct text;
BEGIN
  IF NOT public.is_staff() THEN
    RAISE EXCEPTION 'Unauthorized: staff access required.';
  END IF;

  SELECT * INTO v_set FROM public.quiz_sets WHERE id = p_quiz_set_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Question set not found.';
  END IF;

  IF p_questions IS NULL OR jsonb_typeof(p_questions) <> 'array' THEN
    RAISE EXCEPTION 'Invalid questions payload: expected JSON array.';
  END IF;

  v_import_count := jsonb_array_length(p_questions);
  IF v_import_count = 0 THEN
    RAISE EXCEPTION 'CSV contains zero questions to import.';
  END IF;

  IF p_replace_existing THEN
    SELECT EXISTS (
      SELECT 1
      FROM public.student_answers sa
      JOIN public.questions q ON q.id = sa.question_id
      WHERE q.quiz_set_id = p_quiz_set_id
    ) INTO v_has_answers;

    IF v_has_answers THEN
      RAISE EXCEPTION 'Cannot replace questions in % because students have already answered questions in this set.', v_set.title;
    END IF;

    DELETE FROM public.questions WHERE quiz_set_id = p_quiz_set_id;
    v_existing_count := 0;
    v_next_num := 0;
  ELSE
    SELECT count(*), COALESCE(MAX(question_number), 0)
    INTO v_existing_count, v_next_num
    FROM public.questions
    WHERE quiz_set_id = p_quiz_set_id;
  END IF;

  IF (v_existing_count + v_import_count) > v_set.total_questions THEN
    RAISE EXCEPTION 'Import exceeds % limit (% existing + % imported > % allowed).',
      v_set.title, v_existing_count, v_import_count, v_set.total_questions;
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_questions)
  LOOP
    v_idx := v_idx + 1;
    v_correct := upper(trim(COALESCE(v_item ->> 'correct_option', '')));

    IF trim(COALESCE(v_item ->> 'question_text', '')) = ''
       OR trim(COALESCE(v_item ->> 'option_a', '')) = ''
       OR trim(COALESCE(v_item ->> 'option_b', '')) = ''
       OR trim(COALESCE(v_item ->> 'option_c', '')) = ''
       OR trim(COALESCE(v_item ->> 'option_d', '')) = '' THEN
      RAISE EXCEPTION 'Row % is missing question text or one of options A–D.', v_idx;
    END IF;

    IF v_correct NOT IN ('A', 'B', 'C', 'D') THEN
      RAISE EXCEPTION 'Row % has invalid correct answer "%". Must be A, B, C, or D.', v_idx, v_correct;
    END IF;

    INSERT INTO public.questions (
      quiz_set_id,
      question_number,
      question_text,
      option_a,
      option_b,
      option_c,
      option_d,
      correct_option,
      explanation,
      is_active,
      created_by
    )
    VALUES (
      p_quiz_set_id,
      COALESCE(NULLIF(v_item ->> 'question_number', '')::integer, v_next_num + v_idx),
      trim(v_item ->> 'question_text'),
      trim(v_item ->> 'option_a'),
      trim(v_item ->> 'option_b'),
      trim(v_item ->> 'option_c'),
      trim(v_item ->> 'option_d'),
      v_correct,
      NULLIF(trim(COALESCE(v_item ->> 'explanation', '')), ''),
      true,
      auth.uid()
    );
  END LOOP;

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
    'questions_bulk_imported',
    'questions',
    p_quiz_set_id,
    jsonb_build_object(
      'quiz_set_title', v_set.title,
      'imported_count', v_import_count,
      'replaced_existing', p_replace_existing
    ),
    'Imported questions via CSV'
  );

  RETURN jsonb_build_object(
    'imported_count', v_import_count,
    'total_in_set', v_existing_count + v_import_count
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 6. Safe deletion of an unused question (Staff only)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_delete_question(
  p_question_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_question public.questions%ROWTYPE;
BEGIN
  IF NOT public.is_staff() THEN
    RAISE EXCEPTION 'Unauthorized: staff access required.';
  END IF;

  SELECT * INTO v_question FROM public.questions WHERE id = p_question_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Question not found.';
  END IF;

  IF EXISTS (SELECT 1 FROM public.student_answers WHERE question_id = p_question_id) THEN
    RAISE EXCEPTION 'Cannot delete this question because it has existing student exam answers. Deactivate it instead.';
  END IF;

  DELETE FROM public.questions WHERE id = p_question_id;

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
    auth.uid(),
    public.current_user_role(),
    'question_deleted',
    'questions',
    p_question_id,
    jsonb_build_object('quiz_set_id', v_question.quiz_set_id, 'question_number', v_question.question_number),
    'Deleted unused question from set'
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.admin_get_quiz_sets_with_counts() TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_create_quiz_set(text, text, text, integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_toggle_quiz_set_active(uuid, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_save_question(uuid, uuid, integer, text, text, text, text, text, text, text, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_bulk_import_questions(uuid, jsonb, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_delete_question(uuid) TO authenticated;
