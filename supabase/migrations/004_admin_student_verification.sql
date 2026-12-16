-- ============================================================================
-- Phase 4 Migration 004: Admin Student Verification & Overview RPCs
-- Student Progress Tracking and Online Examination Management System
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Atomic, audited student verification status update (Approve/Reject/Suspend/Reactivate)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_update_student_status(
  p_student_id uuid,
  p_new_status text,
  p_reason text DEFAULT NULL
)
RETURNS public.students
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_existing public.students%ROWTYPE;
  v_updated public.students%ROWTYPE;
  v_clean_status text := lower(trim(COALESCE(p_new_status, '')));
  v_clean_reason text := NULLIF(trim(COALESCE(p_reason, '')), '');
  v_actor_role text := public.current_user_role();
BEGIN
  IF NOT public.is_staff() THEN
    RAISE EXCEPTION 'Unauthorized: only administrators or teachers can verify student accounts.';
  END IF;

  IF v_clean_status NOT IN ('pending_approval', 'approved', 'rejected', 'suspended') THEN
    RAISE EXCEPTION 'Invalid student status: %', p_new_status;
  END IF;

  IF v_clean_status IN ('rejected', 'suspended') AND v_clean_reason IS NULL THEN
    RAISE EXCEPTION 'A reason is required when rejecting or suspending a student account.';
  END IF;

  SELECT *
  INTO v_existing
  FROM public.students
  WHERE id = p_student_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Student record not found.';
  END IF;

  UPDATE public.students
  SET
    status = v_clean_status,
    status_reason = v_clean_reason,
    verified_by = auth.uid(),
    verified_at = now()
  WHERE id = p_student_id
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
    v_actor_role,
    'student_status_changed',
    'students',
    p_student_id,
    jsonb_build_object(
      'status', v_existing.status,
      'status_reason', v_existing.status_reason
    ),
    jsonb_build_object(
      'status', v_updated.status,
      'status_reason', v_updated.status_reason,
      'roll_number', v_updated.roll_number
    ),
    COALESCE(v_clean_reason, 'Status updated to ' || v_clean_status)
  );

  RETURN v_updated;
END;
$$;

-- ----------------------------------------------------------------------------
-- 2. Live Admin Overview metrics directly from PostgreSQL tables
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_get_dashboard_overview()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_total_students integer := 0;
  v_approved_students integer := 0;
  v_pending_students integer := 0;
  v_rejected_students integer := 0;
  v_suspended_students integer := 0;
  v_total_quiz_sets integer := 0;
  v_total_exams integer := 0;
  v_ongoing_exams integer := 0;
  v_submitted_exams integer := 0;
  v_pending_results integer := 0;
  v_published_results integer := 0;
BEGIN
  IF NOT public.is_staff() THEN
    RAISE EXCEPTION 'Unauthorized: only administrators or teachers can view admin overview.';
  END IF;

  SELECT
    count(*),
    count(*) FILTER (WHERE status = 'approved'),
    count(*) FILTER (WHERE status = 'pending_approval'),
    count(*) FILTER (WHERE status = 'rejected'),
    count(*) FILTER (WHERE status = 'suspended')
  INTO
    v_total_students,
    v_approved_students,
    v_pending_students,
    v_rejected_students,
    v_suspended_students
  FROM public.students;

  SELECT count(*) INTO v_total_quiz_sets FROM public.quiz_sets;

  SELECT
    count(*),
    count(*) FILTER (WHERE is_available = true AND now() BETWEEN starts_at AND ends_at)
  INTO v_total_exams, v_ongoing_exams
  FROM public.exam_schedules;

  SELECT count(*)
  INTO v_submitted_exams
  FROM public.quiz_attempts
  WHERE status IN ('submitted', 'auto_submitted');

  SELECT
    count(*) FILTER (WHERE result_status IN ('submitted', 'awaiting_verification', 'approved')),
    count(*) FILTER (WHERE result_status = 'published')
  INTO v_pending_results, v_published_results
  FROM public.exam_results;

  RETURN jsonb_build_object(
    'total_students', v_total_students,
    'approved_students', v_approved_students,
    'pending_students', v_pending_students,
    'rejected_students', v_rejected_students,
    'suspended_students', v_suspended_students,
    'total_quiz_sets', v_total_quiz_sets,
    'total_exams', v_total_exams,
    'ongoing_exams', v_ongoing_exams,
    'submitted_exams', v_submitted_exams,
    'pending_results', v_pending_results,
    'published_results', v_published_results
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.admin_update_student_status(uuid, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_get_dashboard_overview() TO authenticated;
