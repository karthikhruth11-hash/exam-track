-- ============================================================================
-- Additive Feature Migration 013: AI-Powered Quiz Generation & Post-Exam Mentor
-- STRICTLY ADDITIVE: Does not modify any existing table structures or triggers.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. ai_generation_jobs: Admin topic input, PDF/notes context, & research state
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.ai_generation_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_topic text NOT NULL CHECK (char_length(trim(exam_topic)) >= 2),
  subjects jsonb NOT NULL DEFAULT '[]'::jsonb,
  chapters_subtopics text,
  difficulty text NOT NULL DEFAULT 'mixed'
    CHECK (difficulty IN ('mixed', 'easy', 'medium', 'hard')),
  company_category text,
  additional_instructions text,
  uploaded_materials jsonb NOT NULL DEFAULT '[]'::jsonb,
  extracted_context text,
  research_summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  discovered_sources jsonb NOT NULL DEFAULT '[]'::jsonb,
  research_provider text,
  research_mode text,
  research_warning text,
  status text NOT NULL DEFAULT 'draft'
    CHECK (
      status IN (
        'draft',
        'researching',
        'generating_set_a',
        'generating_set_b',
        'generating_set_c',
        'validating',
        'ready_for_review',
        'approved_published',
        'failed'
      )
    ),
  progress_percent integer NOT NULL DEFAULT 0 CHECK (progress_percent BETWEEN 0 AND 100),
  error_message text,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  published_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  published_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ai_generation_jobs_created
  ON public.ai_generation_jobs (created_at DESC);

DROP TRIGGER IF EXISTS trg_ai_generation_jobs_updated_at ON public.ai_generation_jobs;
CREATE TRIGGER trg_ai_generation_jobs_updated_at
  BEFORE UPDATE ON public.ai_generation_jobs
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 2. ai_generated_questions: Staged 20 + 20 + 20 = 60 questions before approval
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.ai_generated_questions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES public.ai_generation_jobs(id) ON DELETE CASCADE,
  set_code text NOT NULL CHECK (set_code IN ('SET_A', 'SET_B', 'SET_C')),
  question_number integer NOT NULL CHECK (question_number BETWEEN 1 AND 20),
  question_text text NOT NULL CHECK (char_length(trim(question_text)) > 0),
  option_a text NOT NULL CHECK (char_length(trim(option_a)) > 0),
  option_b text NOT NULL CHECK (char_length(trim(option_b)) > 0),
  option_c text NOT NULL CHECK (char_length(trim(option_c)) > 0),
  option_d text NOT NULL CHECK (char_length(trim(option_d)) > 0),
  correct_option text NOT NULL CHECK (correct_option IN ('A', 'B', 'C', 'D')),
  explanation text NOT NULL CHECK (char_length(trim(explanation)) > 0),
  subject_name text NOT NULL DEFAULT 'General',
  topic text NOT NULL DEFAULT '',
  subtopic text NOT NULL DEFAULT '',
  difficulty text NOT NULL DEFAULT 'medium'
    CHECK (difficulty IN ('easy', 'medium', 'hard')),
  question_category text NOT NULL DEFAULT 'conceptual',
  source_references jsonb NOT NULL DEFAULT '[]'::jsonb,
  source_url text,
  learning_references jsonb NOT NULL DEFAULT '[]'::jsonb,
  validation_status text NOT NULL DEFAULT 'verified'
    CHECK (validation_status IN ('verified', 'flagged')),
  validation_notes text,
  is_admin_edited boolean NOT NULL DEFAULT false,
  edited_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  edited_at timestamptz,
  published_question_id uuid REFERENCES public.questions(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_ai_job_set_number UNIQUE (job_id, set_code, question_number)
);

CREATE INDEX IF NOT EXISTS idx_ai_generated_questions_job_set
  ON public.ai_generated_questions (job_id, set_code, question_number);

DROP TRIGGER IF EXISTS trg_ai_generated_questions_updated_at ON public.ai_generated_questions;
CREATE TRIGGER trg_ai_generated_questions_updated_at
  BEFORE UPDATE ON public.ai_generated_questions
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 3. ai_question_metadata: 1-to-1 additive metadata for published AI questions
--    Keeps existing public.questions schema completely untouched.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.ai_question_metadata (
  question_id uuid PRIMARY KEY REFERENCES public.questions(id) ON DELETE CASCADE,
  job_id uuid REFERENCES public.ai_generation_jobs(id) ON DELETE SET NULL,
  ai_generated_question_id uuid REFERENCES public.ai_generated_questions(id) ON DELETE SET NULL,
  subject_name text,
  topic text,
  subtopic text,
  difficulty text,
  question_category text,
  source_references jsonb NOT NULL DEFAULT '[]'::jsonb,
  source_url text,
  learning_references jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS trg_ai_question_metadata_updated_at ON public.ai_question_metadata;
CREATE TRIGGER trg_ai_question_metadata_updated_at
  BEFORE UPDATE ON public.ai_question_metadata
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 4. ai_post_exam_learning_guides: Post-exam incorrect answer AI mentor guides
--    Strictly accessible only after exam_results.result_status = 'published'
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.ai_post_exam_learning_guides (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_result_id uuid NOT NULL REFERENCES public.exam_results(id) ON DELETE CASCADE,
  attempt_id uuid NOT NULL REFERENCES public.quiz_attempts(id) ON DELETE CASCADE,
  student_id uuid NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  question_id uuid NOT NULL REFERENCES public.questions(id) ON DELETE CASCADE,
  selected_option text,
  correct_option text NOT NULL CHECK (correct_option IN ('A', 'B', 'C', 'D')),
  why_incorrect text NOT NULL,
  detailed_explanation text NOT NULL,
  subject_name text,
  subtopic text,
  learning_material text NOT NULL,
  practice_questions jsonb NOT NULL DEFAULT '[]'::jsonb,
  source_links jsonb NOT NULL DEFAULT '[]'::jsonb,
  ai_provider text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_ai_learning_attempt_question UNIQUE (attempt_id, question_id)
);

CREATE INDEX IF NOT EXISTS idx_ai_learning_guides_result
  ON public.ai_post_exam_learning_guides (exam_result_id, student_id);

DROP TRIGGER IF EXISTS trg_ai_learning_guides_updated_at ON public.ai_post_exam_learning_guides;
CREATE TRIGGER trg_ai_learning_guides_updated_at
  BEFORE UPDATE ON public.ai_post_exam_learning_guides
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 5. Enable Row Level Security (RLS) & Policies on all 4 new additive tables
-- ----------------------------------------------------------------------------
ALTER TABLE public.ai_generation_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_generated_questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_question_metadata ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_post_exam_learning_guides ENABLE ROW LEVEL SECURITY;

-- ai_generation_jobs: Strictly Staff Only
DROP POLICY IF EXISTS ai_generation_jobs_staff_all ON public.ai_generation_jobs;
CREATE POLICY ai_generation_jobs_staff_all
  ON public.ai_generation_jobs FOR ALL
  TO authenticated
  USING (public.is_staff())
  WITH CHECK (public.is_staff());

-- ai_generated_questions: Strictly Staff Only (answers never visible to students)
DROP POLICY IF EXISTS ai_generated_questions_staff_all ON public.ai_generated_questions;
CREATE POLICY ai_generated_questions_staff_all
  ON public.ai_generated_questions FOR ALL
  TO authenticated
  USING (public.is_staff())
  WITH CHECK (public.is_staff());

-- ai_question_metadata: Staff all; approved students SELECT strictly for PUBLISHED attempt questions
DROP POLICY IF EXISTS ai_question_metadata_staff_all ON public.ai_question_metadata;
CREATE POLICY ai_question_metadata_staff_all
  ON public.ai_question_metadata FOR ALL
  TO authenticated
  USING (public.is_staff())
  WITH CHECK (public.is_staff());

DROP POLICY IF EXISTS ai_question_metadata_student_published_select ON public.ai_question_metadata;
CREATE POLICY ai_question_metadata_student_published_select
  ON public.ai_question_metadata FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.exam_results er
      JOIN public.quiz_attempts qa ON qa.id = er.attempt_id
      CROSS JOIN LATERAL jsonb_array_elements(qa.question_order) AS elem
      WHERE er.student_id = public.current_student_id()
        AND er.result_status = 'published'
        AND (elem ->> 'question_id')::uuid = ai_question_metadata.question_id
    )
  );

-- ai_post_exam_learning_guides: Staff all; students strictly own PUBLISHED results only
DROP POLICY IF EXISTS ai_learning_guides_staff_all ON public.ai_post_exam_learning_guides;
CREATE POLICY ai_learning_guides_staff_all
  ON public.ai_post_exam_learning_guides FOR ALL
  TO authenticated
  USING (public.is_staff())
  WITH CHECK (public.is_staff());

DROP POLICY IF EXISTS ai_learning_guides_student_published_select ON public.ai_post_exam_learning_guides;
CREATE POLICY ai_learning_guides_student_published_select
  ON public.ai_post_exam_learning_guides FOR SELECT
  TO authenticated
  USING (
    student_id = public.current_student_id()
    AND EXISTS (
      SELECT 1
      FROM public.exam_results er
      WHERE er.id = ai_post_exam_learning_guides.exam_result_id
        AND er.attempt_id = ai_post_exam_learning_guides.attempt_id
        AND er.student_id = public.current_student_id()
        AND er.result_status = 'published'
    )
  );

DROP POLICY IF EXISTS ai_learning_guides_student_published_insert ON public.ai_post_exam_learning_guides;
CREATE POLICY ai_learning_guides_student_published_insert
  ON public.ai_post_exam_learning_guides FOR INSERT
  TO authenticated
  WITH CHECK (
    student_id = public.current_student_id()
    AND EXISTS (
      SELECT 1
      FROM public.exam_results er
      WHERE er.id = ai_post_exam_learning_guides.exam_result_id
        AND er.attempt_id = ai_post_exam_learning_guides.attempt_id
        AND er.student_id = public.current_student_id()
        AND er.result_status = 'published'
    )
  );

DROP POLICY IF EXISTS ai_learning_guides_student_published_update ON public.ai_post_exam_learning_guides;
CREATE POLICY ai_learning_guides_student_published_update
  ON public.ai_post_exam_learning_guides FOR UPDATE
  TO authenticated
  USING (
    student_id = public.current_student_id()
    AND EXISTS (
      SELECT 1
      FROM public.exam_results er
      WHERE er.id = ai_post_exam_learning_guides.exam_result_id
        AND er.attempt_id = ai_post_exam_learning_guides.attempt_id
        AND er.student_id = public.current_student_id()
        AND er.result_status = 'published'
    )
  )
  WITH CHECK (
    student_id = public.current_student_id()
    AND EXISTS (
      SELECT 1
      FROM public.exam_results er
      WHERE er.id = ai_post_exam_learning_guides.exam_result_id
        AND er.attempt_id = ai_post_exam_learning_guides.attempt_id
        AND er.student_id = public.current_student_id()
        AND er.result_status = 'published'
    )
  );

-- ----------------------------------------------------------------------------
-- 6. Staff RPCs for AI Job Review, Manual Modification & Safe Publication
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_list_ai_generation_jobs()
RETURNS TABLE (
  id uuid,
  exam_topic text,
  subjects jsonb,
  chapters_subtopics text,
  difficulty text,
  company_category text,
  research_provider text,
  research_mode text,
  research_warning text,
  status text,
  progress_percent integer,
  error_message text,
  set_a_count bigint,
  set_b_count bigint,
  set_c_count bigint,
  total_count bigint,
  published_at timestamptz,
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
    RAISE EXCEPTION 'Unauthorized: staff access required.';
  END IF;

  RETURN QUERY
  SELECT
    j.id,
    j.exam_topic,
    j.subjects,
    j.chapters_subtopics,
    j.difficulty,
    j.company_category,
    j.research_provider,
    j.research_mode,
    j.research_warning,
    j.status,
    j.progress_percent,
    j.error_message,
    count(gq.id) FILTER (WHERE gq.set_code = 'SET_A') AS set_a_count,
    count(gq.id) FILTER (WHERE gq.set_code = 'SET_B') AS set_b_count,
    count(gq.id) FILTER (WHERE gq.set_code = 'SET_C') AS set_c_count,
    count(gq.id) AS total_count,
    j.published_at,
    j.created_at,
    j.updated_at
  FROM public.ai_generation_jobs j
  LEFT JOIN public.ai_generated_questions gq ON gq.job_id = j.id
  GROUP BY j.id
  ORDER BY j.created_at DESC
  LIMIT 25;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_get_ai_generation_job_detail(
  p_job_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_job public.ai_generation_jobs%ROWTYPE;
  v_questions jsonb := '[]'::jsonb;
BEGIN
  IF NOT public.is_staff() THEN
    RAISE EXCEPTION 'Unauthorized: staff access required.';
  END IF;

  SELECT * INTO v_job FROM public.ai_generation_jobs WHERE id = p_job_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'AI generation job not found.';
  END IF;

  SELECT COALESCE(
    jsonb_agg(to_jsonb(gq.*) ORDER BY gq.set_code ASC, gq.question_number ASC),
    '[]'::jsonb
  )
  INTO v_questions
  FROM public.ai_generated_questions gq
  WHERE gq.job_id = p_job_id;

  RETURN jsonb_build_object(
    'job', to_jsonb(v_job),
    'questions', v_questions
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_update_ai_generated_question(
  p_question_id uuid,
  p_question_text text,
  p_option_a text,
  p_option_b text,
  p_option_c text,
  p_option_d text,
  p_correct_option text,
  p_explanation text,
  p_subject_name text DEFAULT NULL,
  p_topic text DEFAULT NULL,
  p_subtopic text DEFAULT NULL,
  p_difficulty text DEFAULT 'medium',
  p_question_category text DEFAULT 'conceptual',
  p_source_url text DEFAULT NULL,
  p_source_references jsonb DEFAULT NULL,
  p_learning_references jsonb DEFAULT NULL
)
RETURNS public.ai_generated_questions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_clean_correct text := upper(trim(COALESCE(p_correct_option, '')));
  v_clean_diff text := lower(trim(COALESCE(p_difficulty, 'medium')));
  v_updated public.ai_generated_questions%ROWTYPE;
BEGIN
  IF NOT public.is_staff() THEN
    RAISE EXCEPTION 'Unauthorized: staff access required.';
  END IF;

  IF trim(COALESCE(p_question_text, '')) = ''
     OR trim(COALESCE(p_option_a, '')) = ''
     OR trim(COALESCE(p_option_b, '')) = ''
     OR trim(COALESCE(p_option_c, '')) = ''
     OR trim(COALESCE(p_option_d, '')) = ''
     OR trim(COALESCE(p_explanation, '')) = '' THEN
    RAISE EXCEPTION 'Question text, all four options, and explanation are required.';
  END IF;

  IF v_clean_correct NOT IN ('A', 'B', 'C', 'D') THEN
    RAISE EXCEPTION 'Correct option must be A, B, C, or D.';
  END IF;

  IF v_clean_diff NOT IN ('easy', 'medium', 'hard') THEN
    v_clean_diff := 'medium';
  END IF;

  UPDATE public.ai_generated_questions
  SET
    question_text = trim(p_question_text),
    option_a = trim(p_option_a),
    option_b = trim(p_option_b),
    option_c = trim(p_option_c),
    option_d = trim(p_option_d),
    correct_option = v_clean_correct,
    explanation = trim(p_explanation),
    subject_name = COALESCE(NULLIF(trim(COALESCE(p_subject_name, '')), ''), subject_name),
    topic = COALESCE(trim(p_topic), topic),
    subtopic = COALESCE(trim(p_subtopic), subtopic),
    difficulty = v_clean_diff,
    question_category = COALESCE(NULLIF(trim(COALESCE(p_question_category, '')), ''), question_category),
    source_url = NULLIF(trim(COALESCE(p_source_url, '')), ''),
    source_references = COALESCE(p_source_references, source_references),
    learning_references = COALESCE(p_learning_references, learning_references),
    validation_status = 'verified',
    is_admin_edited = true,
    edited_by = auth.uid(),
    edited_at = now()
  WHERE id = p_question_id
  RETURNING * INTO v_updated;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Generated question not found.';
  END IF;

  RETURN v_updated;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_delete_ai_generated_question(
  p_question_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_deleted public.ai_generated_questions%ROWTYPE;
BEGIN
  IF NOT public.is_staff() THEN
    RAISE EXCEPTION 'Unauthorized: staff access required.';
  END IF;

  DELETE FROM public.ai_generated_questions
  WHERE id = p_question_id
  RETURNING * INTO v_deleted;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Generated question not found.';
  END IF;

  RETURN jsonb_build_object(
    'deleted_id', v_deleted.id,
    'job_id', v_deleted.job_id,
    'set_code', v_deleted.set_code
  );
END;
$$;

-- Atomically publish strictly 20 + 20 + 20 = 60 approved AI questions into Set A, Set B, Set C
-- Preserves any historical questions referenced by existing student attempts or answers!
CREATE OR REPLACE FUNCTION public.admin_publish_ai_sets_to_bank(
  p_job_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_job public.ai_generation_jobs%ROWTYPE;
  v_cnt_a integer := 0;
  v_cnt_b integer := 0;
  v_cnt_c integer := 0;
  v_set_code text;
  v_quiz_set public.quiz_sets%ROWTYPE;
  v_old_q record;
  v_is_referenced boolean;
  v_gen public.ai_generated_questions%ROWTYPE;
  v_new_q_id uuid;
  v_published_total integer := 0;
  v_archived_legacy integer := 0;
  v_slot integer := 0;
BEGIN
  IF NOT public.is_staff() THEN
    RAISE EXCEPTION 'Unauthorized: staff access required.';
  END IF;

  SELECT * INTO v_job FROM public.ai_generation_jobs WHERE id = p_job_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'AI generation job not found.';
  END IF;

  SELECT
    count(*) FILTER (WHERE set_code = 'SET_A'),
    count(*) FILTER (WHERE set_code = 'SET_B'),
    count(*) FILTER (WHERE set_code = 'SET_C')
  INTO v_cnt_a, v_cnt_b, v_cnt_c
  FROM public.ai_generated_questions
  WHERE job_id = p_job_id;

  IF v_cnt_a <> 20 OR v_cnt_b <> 20 OR v_cnt_c <> 20 THEN
    RAISE EXCEPTION
      'Cannot publish incomplete sets. Set A, Set B, and Set C must each have exactly 20 questions (60 total). Current counts — Set A: %, Set B: %, Set C: %.',
      v_cnt_a, v_cnt_b, v_cnt_c;
  END IF;

  FOREACH v_set_code IN ARRAY ARRAY['SET_A', 'SET_B', 'SET_C'] LOOP
    SELECT * INTO v_quiz_set FROM public.quiz_sets WHERE code = v_set_code FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Target question set % does not exist.', v_set_code;
    END IF;

    -- Safely archive historical questions tied to attempts/answers; remove unused drafts
    FOR v_old_q IN
      SELECT q.id
      FROM public.questions q
      WHERE q.quiz_set_id = v_quiz_set.id
    LOOP
      SELECT (
        EXISTS (SELECT 1 FROM public.student_answers sa WHERE sa.question_id = v_old_q.id)
        OR EXISTS (
          SELECT 1
          FROM public.quiz_attempts qa
          WHERE qa.quiz_set_id = v_quiz_set.id
            AND qa.question_order::text LIKE '%' || v_old_q.id::text || '%'
        )
      ) INTO v_is_referenced;

      IF v_is_referenced THEN
        UPDATE public.questions
        SET is_active = false, question_number = NULL
        WHERE id = v_old_q.id;
        v_archived_legacy := v_archived_legacy + 1;
      ELSE
        DELETE FROM public.questions WHERE id = v_old_q.id;
      END IF;
    END LOOP;

    UPDATE public.quiz_sets
    SET
      is_active = true,
      total_questions = 20,
      description = 'AI Prepared Paper (' || v_quiz_set.title || ') — Topic: ' || left(v_job.exam_topic, 120)
    WHERE id = v_quiz_set.id;

    v_slot := 0;
    FOR v_gen IN
      SELECT *
      FROM public.ai_generated_questions
      WHERE job_id = p_job_id
        AND set_code = v_set_code
      ORDER BY question_number ASC
    LOOP
      v_slot := v_slot + 1;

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
        v_quiz_set.id,
        v_slot,
        v_gen.question_text,
        v_gen.option_a,
        v_gen.option_b,
        v_gen.option_c,
        v_gen.option_d,
        v_gen.correct_option,
        v_gen.explanation,
        true,
        auth.uid()
      )
      RETURNING id INTO v_new_q_id;

      UPDATE public.ai_generated_questions
      SET published_question_id = v_new_q_id
      WHERE id = v_gen.id;

      INSERT INTO public.ai_question_metadata (
        question_id,
        job_id,
        ai_generated_question_id,
        subject_name,
        topic,
        subtopic,
        difficulty,
        question_category,
        source_references,
        source_url,
        learning_references
      )
      VALUES (
        v_new_q_id,
        p_job_id,
        v_gen.id,
        v_gen.subject_name,
        v_gen.topic,
        v_gen.subtopic,
        v_gen.difficulty,
        v_gen.question_category,
        v_gen.source_references,
        v_gen.source_url,
        v_gen.learning_references
      )
      ON CONFLICT (question_id) DO UPDATE SET
        job_id = EXCLUDED.job_id,
        ai_generated_question_id = EXCLUDED.ai_generated_question_id,
        subject_name = EXCLUDED.subject_name,
        topic = EXCLUDED.topic,
        subtopic = EXCLUDED.subtopic,
        difficulty = EXCLUDED.difficulty,
        question_category = EXCLUDED.question_category,
        source_references = EXCLUDED.source_references,
        source_url = EXCLUDED.source_url,
        learning_references = EXCLUDED.learning_references;

      v_published_total := v_published_total + 1;
    END LOOP;
  END LOOP;

  UPDATE public.ai_generation_jobs
  SET
    status = 'approved_published',
    progress_percent = 100,
    published_by = auth.uid(),
    published_at = now()
  WHERE id = p_job_id;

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
    'ai_sets_published',
    'ai_generation_jobs',
    p_job_id,
    jsonb_build_object(
      'exam_topic', v_job.exam_topic,
      'published_questions', v_published_total,
      'archived_legacy_questions', v_archived_legacy
    ),
    'Approved and published AI-generated Set A, Set B, and Set C (20 + 20 + 20 = 60 questions).'
  );

  RETURN jsonb_build_object(
    'job_id', p_job_id,
    'published_questions', v_published_total,
    'archived_legacy_questions', v_archived_legacy
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 7. Student RPC: Fetch incorrect questions + existing AI learning guides
--    Strictly restricted to PUBLISHED exam results owned by signed-in student
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.student_get_published_incorrect_questions(
  p_exam_result_id uuid
)
RETURNS TABLE (
  exam_result_id uuid,
  attempt_id uuid,
  question_id uuid,
  question_position integer,
  question_text text,
  option_a text,
  option_b text,
  option_c text,
  option_d text,
  selected_option text,
  correct_option text,
  base_explanation text,
  subject_name text,
  topic text,
  subtopic text,
  source_references jsonb,
  learning_references jsonb,
  guide_id uuid,
  why_incorrect text,
  detailed_explanation text,
  learning_material text,
  practice_questions jsonb,
  source_links jsonb,
  ai_provider text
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
  FROM public.exam_results er
  WHERE er.id = p_exam_result_id
    AND er.student_id = v_student_id
    AND er.result_status = 'published';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Result is not published yet or does not belong to your account.';
  END IF;

  RETURN QUERY
  SELECT
    v_result.id AS exam_result_id,
    qa.id AS attempt_id,
    q.id AS question_id,
    (elem ->> 'position')::integer AS question_position,
    q.question_text,
    q.option_a,
    q.option_b,
    q.option_c,
    q.option_d,
    sa.selected_option,
    q.correct_option,
    q.explanation AS base_explanation,
    COALESCE(lg.subject_name, qm.subject_name) AS subject_name,
    qm.topic,
    COALESCE(lg.subtopic, qm.subtopic) AS subtopic,
    COALESCE(qm.source_references, '[]'::jsonb) AS source_references,
    COALESCE(qm.learning_references, '[]'::jsonb) AS learning_references,
    lg.id AS guide_id,
    lg.why_incorrect,
    lg.detailed_explanation,
    lg.learning_material,
    COALESCE(lg.practice_questions, '[]'::jsonb) AS practice_questions,
    COALESCE(lg.source_links, '[]'::jsonb) AS source_links,
    lg.ai_provider
  FROM public.quiz_attempts qa
  CROSS JOIN LATERAL jsonb_array_elements(qa.question_order) AS elem
  JOIN public.questions q ON q.id = (elem ->> 'question_id')::uuid
  LEFT JOIN public.student_answers sa
    ON sa.attempt_id = qa.id
   AND sa.question_id = q.id
  LEFT JOIN public.ai_question_metadata qm ON qm.question_id = q.id
  LEFT JOIN public.ai_post_exam_learning_guides lg
    ON lg.attempt_id = qa.id
   AND lg.question_id = q.id
  WHERE qa.id = v_result.attempt_id
    AND COALESCE(sa.selected_option, '') <> q.correct_option
  ORDER BY (elem ->> 'position')::integer ASC;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_list_ai_generation_jobs() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_get_ai_generation_job_detail(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_update_ai_generated_question(uuid, text, text, text, text, text, text, text, text, text, text, text, text, text, jsonb, jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_delete_ai_generated_question(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_publish_ai_sets_to_bank(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.student_get_published_incorrect_questions(uuid) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.admin_list_ai_generation_jobs() TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_get_ai_generation_job_detail(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_update_ai_generated_question(uuid, text, text, text, text, text, text, text, text, text, text, text, text, text, jsonb, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_delete_ai_generated_question(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_publish_ai_sets_to_bank(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.student_get_published_incorrect_questions(uuid) TO authenticated;
