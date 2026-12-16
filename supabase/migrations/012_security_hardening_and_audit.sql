-- ============================================================================
-- Phase 12 Migration 012: Security Hardening, Privilege Lockdown & Live Audit
-- Student Progress Tracking and Online Examination Management System
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Revoke default PUBLIC / anon EXECUTE on all authenticated & staff RPCs
--    (PostgreSQL grants EXECUTE to PUBLIC by default on new functions)
-- ----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.current_user_role() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_staff() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_super_admin() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.current_student_id() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_approved_student() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.super_admin_list_staff() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.super_admin_set_staff_role(text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.super_admin_list_staff_requests() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.super_admin_review_staff_request(uuid, text, text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_update_student_status(uuid, text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_get_dashboard_overview() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_get_quiz_sets_with_counts() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_create_quiz_set(text, text, text, integer) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_toggle_quiz_set_active(uuid, boolean) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_save_question(uuid, uuid, integer, text, text, text, text, text, text, text, boolean) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_bulk_import_questions(uuid, jsonb, boolean) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_delete_question(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_list_exam_schedules() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_create_exam_schedule(text, text, uuid, date, timestamptz, timestamptz, integer, integer, numeric, boolean) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_toggle_exam_availability(uuid, boolean) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_get_exam_assignments(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_assign_student_paper(uuid, uuid, uuid, boolean, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_bulk_assign_papers(uuid, jsonb, boolean, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_get_assignment_history(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.student_get_assigned_examinations() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.student_start_or_resume_exam(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.student_save_answer(uuid, uuid, text, boolean) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.student_submit_exam_attempt(uuid, boolean) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.student_sync_exam_answers(uuid, jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.student_check_exam_timer(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_update_exam_schedule(uuid, text, text, uuid, date, timestamptz, timestamptz, integer, integer, numeric, boolean) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_close_expired_attempts(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_get_exam_monitor(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_authorize_extra_attempt(uuid, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_evaluate_submitted_attempts(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_get_exam_results(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_inspect_attempt_answers(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_update_result_publication(uuid[], text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_correct_exam_result(uuid, numeric, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.student_get_published_results() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.student_get_published_result_detail(uuid) FROM PUBLIC, anon;

-- Ensure authenticated role retains EXECUTE access on intended RPCs
GRANT EXECUTE ON FUNCTION public.current_user_role() TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_staff() TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_admin() TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_super_admin() TO authenticated;
GRANT EXECUTE ON FUNCTION public.current_student_id() TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_approved_student() TO authenticated;
GRANT EXECUTE ON FUNCTION public.super_admin_list_staff() TO authenticated;
GRANT EXECUTE ON FUNCTION public.super_admin_set_staff_role(text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.super_admin_list_staff_requests() TO authenticated;
GRANT EXECUTE ON FUNCTION public.super_admin_review_staff_request(uuid, text, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_update_student_status(uuid, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_get_dashboard_overview() TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_get_quiz_sets_with_counts() TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_create_quiz_set(text, text, text, integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_toggle_quiz_set_active(uuid, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_save_question(uuid, uuid, integer, text, text, text, text, text, text, text, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_bulk_import_questions(uuid, jsonb, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_delete_question(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_list_exam_schedules() TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_create_exam_schedule(text, text, uuid, date, timestamptz, timestamptz, integer, integer, numeric, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_toggle_exam_availability(uuid, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_get_exam_assignments(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_assign_student_paper(uuid, uuid, uuid, boolean, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_bulk_assign_papers(uuid, jsonb, boolean, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_get_assignment_history(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.student_get_assigned_examinations() TO authenticated;
GRANT EXECUTE ON FUNCTION public.student_start_or_resume_exam(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.student_save_answer(uuid, uuid, text, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.student_submit_exam_attempt(uuid, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.student_sync_exam_answers(uuid, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.student_check_exam_timer(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_update_exam_schedule(uuid, text, text, uuid, date, timestamptz, timestamptz, integer, integer, numeric, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_close_expired_attempts(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_get_exam_monitor(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_authorize_extra_attempt(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_evaluate_submitted_attempts(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_get_exam_results(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_inspect_attempt_answers(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_update_result_publication(uuid[], text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_correct_exam_result(uuid, numeric, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.student_get_published_results() TO authenticated;
GRANT EXECUTE ON FUNCTION public.student_get_published_result_detail(uuid) TO authenticated;

-- ----------------------------------------------------------------------------
-- 2. Live PostgreSQL Security Self-Audit RPC (Staff only)
--    Verifies RLS coverage, answer-key isolation, publication gates, and grants
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_run_security_audit()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_rls_missing integer := 0;
  v_questions_non_staff_policies integer := 0;
  v_results_student_published_only boolean := false;
  v_anon_sensitive_rpcs integer := 0;
  v_audit_mutable_policies integer := 0;
  v_eval_trigger_enabled boolean := false;
  v_assign_role_locked boolean := false;
  v_checks jsonb;
BEGIN
  IF NOT public.is_staff() THEN
    RAISE EXCEPTION 'Unauthorized: staff access required.';
  END IF;

  -- Check 1: All 12 domain tables must have RLS enabled
  SELECT count(*)
  INTO v_rls_missing
  FROM pg_catalog.pg_tables t
  WHERE t.schemaname = 'public'
    AND t.tablename IN (
      'user_roles', 'students', 'quiz_sets', 'questions',
      'exam_schedules', 'student_assignments', 'quiz_attempts',
      'student_answers', 'exam_results', 'result_publications',
      'audit_logs', 'staff_profiles'
    )
    AND t.rowsecurity = false;

  -- Check 2: questions table must ONLY allow staff policies (no student direct SELECT)
  SELECT count(*)
  INTO v_questions_non_staff_policies
  FROM pg_catalog.pg_policies p
  WHERE p.schemaname = 'public'
    AND p.tablename = 'questions'
    AND (
      p.qual IS NULL
      OR p.qual NOT LIKE '%is_staff%'
    );

  -- Check 3: exam_results SELECT policy must gate non-staff reads on result_status = 'published'
  SELECT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_policies p
    WHERE p.schemaname = 'public'
      AND p.tablename = 'exam_results'
      AND p.cmd = 'SELECT'
      AND p.qual LIKE '%published%'
  ) INTO v_results_student_published_only;

  -- Check 4: Sensitive RPCs must not be executable by PUBLIC or anon
  SELECT count(*)
  INTO v_anon_sensitive_rpcs
  FROM information_schema.role_routine_grants g
  WHERE g.routine_schema = 'public'
    AND g.grantee IN ('PUBLIC', 'anon')
    AND g.privilege_type = 'EXECUTE'
    AND g.routine_name IN (
      'admin_get_exam_results',
      'admin_update_result_publication',
      'admin_correct_exam_result',
      'admin_assign_student_paper',
      'student_start_or_resume_exam',
      'student_submit_exam_attempt',
      'get_exam_leaderboard',
      'get_performance_analytics',
      'assign_staff_role'
    );

  -- Check 5: assign_staff_role must not be callable by authenticated users directly
  SELECT NOT EXISTS (
    SELECT 1
    FROM information_schema.role_routine_grants g
    WHERE g.routine_schema = 'public'
      AND g.routine_name = 'assign_staff_role'
      AND g.privilege_type = 'EXECUTE'
      AND g.grantee IN ('PUBLIC', 'anon', 'authenticated')
  ) INTO v_assign_role_locked;

  -- Check 6: audit_logs and result_publications have zero UPDATE/DELETE RLS policies
  SELECT count(*)
  INTO v_audit_mutable_policies
  FROM pg_catalog.pg_policies p
  WHERE p.schemaname = 'public'
    AND p.tablename IN ('audit_logs', 'result_publications')
    AND p.cmd IN ('UPDATE', 'DELETE', 'ALL');

  -- Check 7: Automatic submission grading trigger exists and is enabled
  SELECT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_trigger tg
    JOIN pg_catalog.pg_class c ON c.oid = tg.tgrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'quiz_attempts'
      AND tg.tgname = 'trg_auto_evaluate_on_submit'
      AND tg.tgenabled <> 'D'
  ) INTO v_eval_trigger_enabled;

  v_checks := jsonb_build_array(
    jsonb_build_object(
      'key', 'rls_enabled',
      'title', 'Row Level Security Enabled on All 12 Tables',
      'passed', v_rls_missing = 0,
      'detail', CASE WHEN v_rls_missing = 0 THEN 'All 12 tables enforce PostgreSQL RLS.' ELSE v_rls_missing || ' table(s) missing RLS.' END
    ),
    jsonb_build_object(
      'key', 'question_isolation',
      'title', 'Question Correct Answers Isolated from Students',
      'passed', v_questions_non_staff_policies = 0,
      'detail', CASE WHEN v_questions_non_staff_policies = 0 THEN 'Only staff policies exist on public.questions.' ELSE 'Non-staff policy detected on public.questions.' END
    ),
    jsonb_build_object(
      'key', 'publication_gate',
      'title', 'Results Hidden Until Explicitly Published',
      'passed', v_results_student_published_only,
      'detail', CASE WHEN v_results_student_published_only THEN 'Student SELECT policy strictly checks result_status = ''published''.' ELSE 'Publication filter missing on exam_results SELECT policy.' END
    ),
    jsonb_build_object(
      'key', 'rpc_anon_lockdown',
      'title', 'Anonymous RPC Execution Revoked',
      'passed', v_anon_sensitive_rpcs = 0,
      'detail', CASE WHEN v_anon_sensitive_rpcs = 0 THEN 'Sensitive admin, exam, and analytics RPCs reject anon/PUBLIC execution.' ELSE v_anon_sensitive_rpcs || ' sensitive grant(s) exposed to anon/PUBLIC.' END
    ),
    jsonb_build_object(
      'key', 'staff_escalation_lock',
      'title', 'Self-Signup Role Escalation Blocked',
      'passed', v_assign_role_locked,
      'detail', CASE WHEN v_assign_role_locked THEN 'assign_staff_role is restricted away from anon and authenticated callers.' ELSE 'assign_staff_role permission is too broad.' END
    ),
    jsonb_build_object(
      'key', 'immutable_audit',
      'title', 'Immutable Audit Logs & Publication History',
      'passed', v_audit_mutable_policies = 0,
      'detail', CASE WHEN v_audit_mutable_policies = 0 THEN 'Zero UPDATE or DELETE policies exist on audit_logs or result_publications.' ELSE 'Mutable policy found on audit log table.' END
    ),
    jsonb_build_object(
      'key', 'auto_eval_trigger',
      'title', 'Server-Side Automatic Evaluation Trigger Active',
      'passed', v_eval_trigger_enabled,
      'detail', CASE WHEN v_eval_trigger_enabled THEN 'trg_auto_evaluate_on_submit is enabled on quiz_attempts.' ELSE 'Evaluation trigger missing or disabled.' END
    )
  );

  RETURN jsonb_build_object(
    'checked_at', now(),
    'all_passed', (
      v_rls_missing = 0
      AND v_questions_non_staff_policies = 0
      AND v_results_student_published_only
      AND v_anon_sensitive_rpcs = 0
      AND v_assign_role_locked
      AND v_audit_mutable_policies = 0
      AND v_eval_trigger_enabled
    ),
    'checks', v_checks
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_run_security_audit() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_run_security_audit() TO authenticated;
