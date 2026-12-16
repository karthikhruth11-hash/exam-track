-- ============================================================================
-- Phase 11 Migration 011: Set-Wise & Overall Leaderboard and Analytics RPCs
-- Student Progress Tracking and Online Examination Management System
-- Privacy-safe: student email addresses are never returned by analytics or
-- leaderboard RPCs, and students only see published results.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. List schedules with published/evaluated counts for analytics filtering
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_analytics_exam_schedules()
RETURNS TABLE (
  id uuid,
  title text,
  exam_date date,
  published_count bigint,
  evaluated_count bigint
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_is_staff boolean := public.is_staff();
  v_student_id uuid := public.current_student_id();
BEGIN
  IF NOT v_is_staff AND NOT public.is_approved_student() THEN
    RAISE EXCEPTION 'Unauthorized: approved student or staff access required.';
  END IF;

  RETURN QUERY
  SELECT
    es.id,
    es.title,
    es.exam_date,
    count(er.id) FILTER (WHERE er.result_status = 'published') AS published_count,
    CASE
      WHEN v_is_staff THEN count(er.id)
      ELSE count(er.id) FILTER (WHERE er.result_status = 'published')
    END AS evaluated_count
  FROM public.exam_schedules es
  LEFT JOIN public.exam_results er
    ON er.exam_schedule_id = es.id
   AND (
     v_is_staff
     OR er.result_status = 'published'
   )
  WHERE v_is_staff
     OR EXISTS (
       SELECT 1
       FROM public.exam_results er2
       WHERE er2.exam_schedule_id = es.id
         AND er2.result_status = 'published'
     )
     OR EXISTS (
       SELECT 1
       FROM public.student_assignments sa
       WHERE sa.exam_schedule_id = es.id
         AND sa.student_id = v_student_id
     )
  GROUP BY es.id, es.title, es.exam_date
  ORDER BY es.exam_date DESC, es.created_at DESC;
END;
$$;

-- ----------------------------------------------------------------------------
-- 2. Leaderboard (Overall, Set A, Set B, Set C) — Published results only
--    Sorted descending by marks_obtained, earliest submitted_at as tie-breaker
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_exam_leaderboard(
  p_exam_schedule_id uuid DEFAULT NULL,
  p_quiz_set_code text DEFAULT 'ALL'
)
RETURNS TABLE (
  exam_result_id uuid,
  rank_position bigint,
  student_id uuid,
  roll_number text,
  student_name text,
  exam_schedule_id uuid,
  exam_title text,
  quiz_set_code text,
  quiz_set_title text,
  marks_obtained numeric,
  total_marks numeric,
  percentage numeric,
  submitted_at timestamptz,
  is_current_student boolean
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_is_staff boolean := public.is_staff();
  v_student_id uuid := public.current_student_id();
  v_set_filter text := upper(trim(COALESCE(p_quiz_set_code, 'ALL')));
BEGIN
  IF NOT v_is_staff AND NOT public.is_approved_student() THEN
    RAISE EXCEPTION 'Unauthorized: approved student or staff access required.';
  END IF;

  RETURN QUERY
  SELECT
    er.id AS exam_result_id,
    dense_rank() OVER (
      ORDER BY er.marks_obtained DESC, er.percentage DESC, er.submitted_at ASC
    ) AS rank_position,
    er.student_id,
    s.roll_number,
    s.full_name AS student_name,
    er.exam_schedule_id,
    es.title AS exam_title,
    qs.code AS quiz_set_code,
    qs.title AS quiz_set_title,
    er.marks_obtained,
    er.total_marks,
    er.percentage,
    er.submitted_at,
    (v_student_id IS NOT NULL AND er.student_id = v_student_id) AS is_current_student
  FROM public.exam_results er
  JOIN public.students s ON s.id = er.student_id
  JOIN public.exam_schedules es ON es.id = er.exam_schedule_id
  JOIN public.quiz_sets qs ON qs.id = er.quiz_set_id
  WHERE er.result_status = 'published'
    AND (p_exam_schedule_id IS NULL OR er.exam_schedule_id = p_exam_schedule_id)
    AND (v_set_filter = 'ALL' OR upper(qs.code) = v_set_filter)
  ORDER BY er.marks_obtained DESC, er.percentage DESC, er.submitted_at ASC;
END;
$$;

-- ----------------------------------------------------------------------------
-- 3. Comprehensive Performance Analytics JSONB RPC
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_performance_analytics(
  p_exam_schedule_id uuid DEFAULT NULL,
  p_include_unpublished boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_is_staff boolean := public.is_staff();
  v_student_id uuid := public.current_student_id();
  v_allow_unpublished boolean := (v_is_staff AND COALESCE(p_include_unpublished, false));
  v_summary jsonb;
  v_set_wise jsonb;
  v_score_dist jsonb;
  v_exam_trend jsonb;
  v_individual_summary jsonb := NULL;
  v_individual_history jsonb := '[]'::jsonb;
  v_student_performances jsonb := '[]'::jsonb;
BEGIN
  IF NOT v_is_staff AND NOT public.is_approved_student() THEN
    RAISE EXCEPTION 'Unauthorized: approved student or staff access required.';
  END IF;

  WITH scoped AS (
    SELECT
      er.*,
      qs.code AS set_code,
      qs.title AS set_title,
      es.title AS exam_title,
      es.exam_date,
      s.roll_number,
      s.full_name
    FROM public.exam_results er
    JOIN public.quiz_sets qs ON qs.id = er.quiz_set_id
    JOIN public.exam_schedules es ON es.id = er.exam_schedule_id
    JOIN public.students s ON s.id = er.student_id
    WHERE (p_exam_schedule_id IS NULL OR er.exam_schedule_id = p_exam_schedule_id)
      AND (
        v_allow_unpublished
        OR er.result_status = 'published'
      )
  )
  SELECT jsonb_build_object(
    'total_results', count(*),
    'average_marks', COALESCE(round(avg(marks_obtained), 2), 0),
    'average_percentage', COALESCE(round(avg(percentage), 2), 0),
    'highest_marks', COALESCE(max(marks_obtained), 0),
    'highest_percentage', COALESCE(max(percentage), 0),
    'lowest_marks', COALESCE(min(marks_obtained), 0),
    'lowest_percentage', COALESCE(min(percentage), 0),
    'correct_count', COALESCE(sum(correct_count), 0),
    'incorrect_count', COALESCE(sum(incorrect_count), 0),
    'unanswered_count', COALESCE(sum(unanswered_count), 0),
    'correct_percentage', COALESCE(
      round((sum(correct_count)::numeric / NULLIF(sum(total_questions), 0)) * 100, 1),
      0
    ),
    'incorrect_percentage', COALESCE(
      round((sum(incorrect_count)::numeric / NULLIF(sum(total_questions), 0)) * 100, 1),
      0
    ),
    'unanswered_percentage', COALESCE(
      round((sum(unanswered_count)::numeric / NULLIF(sum(total_questions), 0)) * 100, 1),
      0
    )
  )
  INTO v_summary
  FROM scoped;

  WITH scoped AS (
    SELECT
      er.*,
      qs.code AS set_code,
      qs.title AS set_title
    FROM public.exam_results er
    JOIN public.quiz_sets qs ON qs.id = er.quiz_set_id
    WHERE (p_exam_schedule_id IS NULL OR er.exam_schedule_id = p_exam_schedule_id)
      AND (v_allow_unpublished OR er.result_status = 'published')
  )
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'code', set_code,
        'title', set_title,
        'submissions', submissions,
        'average_marks', average_marks,
        'highest_marks', highest_marks,
        'lowest_marks', lowest_marks,
        'average_percentage', average_percentage,
        'correct_percentage', correct_percentage,
        'incorrect_percentage', incorrect_percentage
      )
      ORDER BY set_code
    ),
    '[]'::jsonb
  )
  INTO v_set_wise
  FROM (
    SELECT
      set_code,
      set_title,
      count(*) AS submissions,
      round(avg(marks_obtained), 2) AS average_marks,
      max(marks_obtained) AS highest_marks,
      min(marks_obtained) AS lowest_marks,
      round(avg(percentage), 2) AS average_percentage,
      COALESCE(round((sum(correct_count)::numeric / NULLIF(sum(total_questions), 0)) * 100, 1), 0) AS correct_percentage,
      COALESCE(round((sum(incorrect_count)::numeric / NULLIF(sum(total_questions), 0)) * 100, 1), 0) AS incorrect_percentage
    FROM scoped
    GROUP BY set_code, set_title
  ) s;

  WITH brackets AS (
    SELECT
      b.bracket,
      b.sort_order,
      (
        SELECT count(*)
        FROM public.exam_results er
        WHERE (p_exam_schedule_id IS NULL OR er.exam_schedule_id = p_exam_schedule_id)
          AND (v_allow_unpublished OR er.result_status = 'published')
          AND (
            (b.sort_order = 1 AND er.percentage < 40)
            OR (b.sort_order = 2 AND er.percentage >= 40 AND er.percentage < 60)
            OR (b.sort_order = 3 AND er.percentage >= 60 AND er.percentage < 80)
            OR (b.sort_order = 4 AND er.percentage >= 80)
          )
      ) AS students
    FROM (
      VALUES
        ('<40%', 1),
        ('40-59%', 2),
        ('60-79%', 3),
        ('80-100%', 4)
    ) AS b(bracket, sort_order)
  )
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object('bracket', bracket, 'students', students)
      ORDER BY sort_order
    ),
    '[]'::jsonb
  )
  INTO v_score_dist
  FROM brackets;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'exam_schedule_id', exam_schedule_id,
        'exam_title', exam_title,
        'exam_date', exam_date,
        'average_percentage', average_percentage
      )
      ORDER BY exam_date ASC
    ),
    '[]'::jsonb
  )
  INTO v_exam_trend
  FROM (
    SELECT
      es.id AS exam_schedule_id,
      es.title AS exam_title,
      es.exam_date,
      round(avg(er.percentage), 2) AS average_percentage
    FROM public.exam_results er
    JOIN public.exam_schedules es ON es.id = er.exam_schedule_id
    WHERE (p_exam_schedule_id IS NULL OR er.exam_schedule_id = p_exam_schedule_id)
      AND (v_allow_unpublished OR er.result_status = 'published')
    GROUP BY es.id, es.title, es.exam_date
  ) t;

  IF v_student_id IS NOT NULL THEN
    SELECT jsonb_build_object(
      'total_exams', count(*),
      'total_questions', COALESCE(sum(er.total_questions), 0),
      'average_marks', COALESCE(round(avg(er.marks_obtained), 2), 0),
      'average_percentage', COALESCE(round(avg(er.percentage), 2), 0),
      'highest_marks', COALESCE(max(er.marks_obtained), 0),
      'lowest_marks', COALESCE(min(er.marks_obtained), 0),
      'correct_count', COALESCE(sum(er.correct_count), 0),
      'incorrect_count', COALESCE(sum(er.incorrect_count), 0),
      'unanswered_count', COALESCE(sum(er.unanswered_count), 0),
      'correct_percentage', COALESCE(
        round((sum(er.correct_count)::numeric / NULLIF(sum(er.total_questions), 0)) * 100, 1),
        0
      ),
      'incorrect_percentage', COALESCE(
        round((sum(er.incorrect_count)::numeric / NULLIF(sum(er.total_questions), 0)) * 100, 1),
        0
      )
    )
    INTO v_individual_summary
    FROM public.exam_results er
    WHERE er.student_id = v_student_id
      AND er.result_status = 'published'
      AND (p_exam_schedule_id IS NULL OR er.exam_schedule_id = p_exam_schedule_id);

    SELECT COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'exam_result_id', er.id,
          'exam_title', es.title,
          'exam_date', es.exam_date,
          'quiz_set_title', qs.title,
          'marks_obtained', er.marks_obtained,
          'total_marks', er.total_marks,
          'percentage', er.percentage,
          'class_average_percentage', COALESCE(
            (
              SELECT round(avg(er_all.percentage), 2)
              FROM public.exam_results er_all
              WHERE er_all.exam_schedule_id = er.exam_schedule_id
                AND er_all.result_status = 'published'
            ),
            er.percentage
          ),
          'correct_count', er.correct_count,
          'incorrect_count', er.incorrect_count,
          'unanswered_count', er.unanswered_count,
          'submitted_at', er.submitted_at
        )
        ORDER BY es.exam_date ASC, er.submitted_at ASC
      ),
      '[]'::jsonb
    )
    INTO v_individual_history
    FROM public.exam_results er
    JOIN public.exam_schedules es ON es.id = er.exam_schedule_id
    JOIN public.quiz_sets qs ON qs.id = er.quiz_set_id
    WHERE er.student_id = v_student_id
      AND er.result_status = 'published'
      AND (p_exam_schedule_id IS NULL OR er.exam_schedule_id = p_exam_schedule_id);
  END IF;

  IF v_is_staff THEN
    SELECT COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'student_id', student_id,
          'roll_number', roll_number,
          'full_name', full_name,
          'exams_count', exams_count,
          'average_marks', average_marks,
          'highest_marks', highest_marks,
          'lowest_marks', lowest_marks,
          'average_percentage', average_percentage,
          'correct_percentage', correct_percentage
        )
        ORDER BY average_percentage DESC, roll_number ASC
      ),
      '[]'::jsonb
    )
    INTO v_student_performances
    FROM (
      SELECT
        s.id AS student_id,
        s.roll_number,
        s.full_name,
        count(*) AS exams_count,
        round(avg(er.marks_obtained), 2) AS average_marks,
        max(er.marks_obtained) AS highest_marks,
        min(er.marks_obtained) AS lowest_marks,
        round(avg(er.percentage), 2) AS average_percentage,
        COALESCE(round((sum(er.correct_count)::numeric / NULLIF(sum(er.total_questions), 0)) * 100, 1), 0) AS correct_percentage
      FROM public.exam_results er
      JOIN public.students s ON s.id = er.student_id
      WHERE (p_exam_schedule_id IS NULL OR er.exam_schedule_id = p_exam_schedule_id)
        AND (v_allow_unpublished OR er.result_status = 'published')
      GROUP BY s.id, s.roll_number, s.full_name
    ) sp;
  END IF;

  RETURN jsonb_build_object(
    'summary', v_summary,
    'set_wise', v_set_wise,
    'score_distribution', v_score_dist,
    'exam_trend', v_exam_trend,
    'individual_summary', v_individual_summary,
    'individual_history', v_individual_history,
    'student_performances', v_student_performances
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_analytics_exam_schedules() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_exam_leaderboard(uuid, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_performance_analytics(uuid, boolean) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.get_analytics_exam_schedules() TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_exam_leaderboard(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_performance_analytics(uuid, boolean) TO authenticated;
