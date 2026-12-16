-- ============================================================================
-- Additive Migration 015: Advanced Dynamic Exam Security & Anti-Cheating Protocol
-- Preserves all existing tables, triggers, evaluation, and submission RPCs.
-- Adds:
--   1. public.exam_security_policies (per-exam configurable violation thresholds)
--   2. public.exam_security_sessions (authoritative attempt security state)
--   3. public.exam_security_events (deduplicated real-time security event timeline)
--   4. Strict RLS + SECURITY DEFINER RPCs for anti-bypass enforcement & monitoring
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Tables
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.exam_security_policies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_schedule_id uuid NOT NULL UNIQUE REFERENCES public.exam_schedules(id) ON DELETE CASCADE,
  max_tab_violations integer NOT NULL DEFAULT 2 CHECK (max_tab_violations >= 1 AND max_tab_violations <= 10),
  max_fullscreen_violations integer NOT NULL DEFAULT 2 CHECK (max_fullscreen_violations >= 1 AND max_fullscreen_violations <= 10),
  require_fullscreen boolean NOT NULL DEFAULT true,
  enable_devtools_guard boolean NOT NULL DEFAULT true,
  updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.exam_security_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  attempt_id uuid NOT NULL UNIQUE REFERENCES public.quiz_attempts(id) ON DELETE CASCADE,
  assignment_id uuid NOT NULL REFERENCES public.student_assignments(id) ON DELETE CASCADE,
  student_id uuid NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  exam_schedule_id uuid NOT NULL REFERENCES public.exam_schedules(id) ON DELETE CASCADE,
  max_tab_violations integer NOT NULL DEFAULT 2 CHECK (max_tab_violations >= 1),
  max_fullscreen_violations integer NOT NULL DEFAULT 2 CHECK (max_fullscreen_violations >= 1),
  tab_violation_count integer NOT NULL DEFAULT 0 CHECK (tab_violation_count >= 0),
  fullscreen_violation_count integer NOT NULL DEFAULT 0 CHECK (fullscreen_violation_count >= 0),
  total_violation_count integer NOT NULL DEFAULT 0 CHECK (total_violation_count >= 0),
  warning_stage integer NOT NULL DEFAULT 0 CHECK (warning_stage >= 0),
  security_status text NOT NULL DEFAULT 'monitoring'
    CHECK (security_status IN ('monitoring', 'warned_1', 'final_warning_2', 'terminated', 'completed_clean')),
  is_terminated boolean NOT NULL DEFAULT false,
  termination_reason text,
  terminated_at timestamptz,
  active_client_token text,
  last_heartbeat_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.exam_security_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  security_session_id uuid NOT NULL REFERENCES public.exam_security_sessions(id) ON DELETE CASCADE,
  attempt_id uuid NOT NULL REFERENCES public.quiz_attempts(id) ON DELETE CASCADE,
  student_id uuid NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  exam_schedule_id uuid NOT NULL REFERENCES public.exam_schedules(id) ON DELETE CASCADE,
  event_key text NOT NULL,
  event_type text NOT NULL CHECK (
    event_type IN (
      'session_started',
      'page_refresh_resume',
      'tab_switch',
      'window_blur',
      'visibility_hidden',
      'window_minimize',
      'fullscreen_exit',
      'fullscreen_restored',
      'restricted_shortcut',
      'clipboard_attempt',
      'context_menu_attempt',
      'devtools_suspect',
      'navigation_attempt',
      'duplicate_tab_blocked',
      'exam_terminated'
    )
  ),
  counts_as_tab_strike boolean NOT NULL DEFAULT false,
  counts_as_fullscreen_strike boolean NOT NULL DEFAULT false,
  warning_number integer NOT NULL DEFAULT 0,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_exam_security_event_key UNIQUE (attempt_id, event_key)
);

CREATE INDEX IF NOT EXISTS idx_exam_sec_sessions_schedule
  ON public.exam_security_sessions (exam_schedule_id, security_status, is_terminated);

CREATE INDEX IF NOT EXISTS idx_exam_sec_sessions_student
  ON public.exam_security_sessions (student_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_exam_sec_events_attempt_time
  ON public.exam_security_events (attempt_id, occurred_at DESC);

CREATE INDEX IF NOT EXISTS idx_exam_sec_events_schedule_type
  ON public.exam_security_events (exam_schedule_id, event_type);

DROP TRIGGER IF EXISTS trg_exam_security_policies_updated_at ON public.exam_security_policies;
CREATE TRIGGER trg_exam_security_policies_updated_at
  BEFORE UPDATE ON public.exam_security_policies
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_exam_security_sessions_updated_at ON public.exam_security_sessions;
CREATE TRIGGER trg_exam_security_sessions_updated_at
  BEFORE UPDATE ON public.exam_security_sessions
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 2. Strict Row Level Security (Prevent Client-Side Forgery or Reset)
-- ----------------------------------------------------------------------------
ALTER TABLE public.exam_security_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.exam_security_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.exam_security_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS exam_sec_policies_staff_read ON public.exam_security_policies;
CREATE POLICY exam_sec_policies_staff_read
  ON public.exam_security_policies
  FOR SELECT
  TO authenticated
  USING (public.is_staff());

DROP POLICY IF EXISTS exam_sec_policies_admin_write ON public.exam_security_policies;
CREATE POLICY exam_sec_policies_admin_write
  ON public.exam_security_policies
  FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS exam_sec_sessions_student_read ON public.exam_security_sessions;
CREATE POLICY exam_sec_sessions_student_read
  ON public.exam_security_sessions
  FOR SELECT
  TO authenticated
  USING (
    student_id = public.current_student_id()
    OR public.is_staff()
  );

DROP POLICY IF EXISTS exam_sec_events_student_read ON public.exam_security_events;
CREATE POLICY exam_sec_events_student_read
  ON public.exam_security_events
  FOR SELECT
  TO authenticated
  USING (
    student_id = public.current_student_id()
    OR public.is_staff()
  );

-- ----------------------------------------------------------------------------
-- 3. Trigger: Keep security_status aligned on clean completion vs termination
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.trg_fn_exam_security_on_attempt_finish()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.status IN ('submitted', 'auto_submitted', 'expired')
     AND (TG_OP = 'UPDATE' AND OLD.status = 'in_progress') THEN
    UPDATE public.exam_security_sessions
    SET
      security_status = CASE WHEN is_terminated THEN 'terminated' ELSE 'completed_clean' END,
      updated_at = now()
    WHERE attempt_id = NEW.id
      AND is_terminated = false
      AND security_status <> 'completed_clean';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_exam_security_on_attempt_finish ON public.quiz_attempts;
CREATE TRIGGER trg_exam_security_on_attempt_finish
  AFTER UPDATE OF status ON public.quiz_attempts
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_fn_exam_security_on_attempt_finish();

-- ----------------------------------------------------------------------------
-- 4. Internal helper: serialize security state JSON cleanly
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._serialize_exam_security_state(
  p_session public.exam_security_sessions,
  p_attempt public.quiz_attempts,
  p_require_fullscreen boolean DEFAULT true,
  p_enable_devtools_guard boolean DEFAULT true,
  p_duplicate_ignored boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE sql
STABLE
AS $$
  SELECT jsonb_build_object(
    'session_id', p_session.id,
    'attempt_id', p_session.attempt_id,
    'attempt_status', p_attempt.status,
    'submitted_at', p_attempt.submitted_at,
    'max_tab_violations', p_session.max_tab_violations,
    'max_fullscreen_violations', p_session.max_fullscreen_violations,
    'tab_violation_count', p_session.tab_violation_count,
    'fullscreen_violation_count', p_session.fullscreen_violation_count,
    'total_violation_count', p_session.total_violation_count,
    'warning_stage', p_session.warning_stage,
    'security_status', p_session.security_status,
    'is_terminated', p_session.is_terminated,
    'termination_reason', p_session.termination_reason,
    'terminated_at', p_session.terminated_at,
    'require_fullscreen', p_require_fullscreen,
    'enable_devtools_guard', p_enable_devtools_guard,
    'locked', (p_attempt.status <> 'in_progress' OR p_session.is_terminated),
    'duplicate_ignored', p_duplicate_ignored,
    'server_now', now()
  );
$$;

-- ----------------------------------------------------------------------------
-- 5. Internal helper: flush pending answers atomically while attempt is active
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._flush_attempt_answers_internal(
  p_attempt public.quiz_attempts,
  p_answers jsonb
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_item jsonb;
  v_q_id uuid;
  v_opt text;
  v_marked boolean;
  v_valid boolean;
  v_synced integer := 0;
BEGIN
  IF p_attempt.status <> 'in_progress' OR now() > p_attempt.deadline_at THEN
    RETURN 0;
  END IF;

  IF p_answers IS NULL OR jsonb_typeof(p_answers) <> 'array' THEN
    RETURN 0;
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_answers)
  LOOP
    BEGIN
      v_q_id := (v_item ->> 'question_id')::uuid;
    EXCEPTION WHEN others THEN
      CONTINUE;
    END;
    v_opt := NULLIF(upper(trim(COALESCE(v_item ->> 'selected_option', ''))), '');
    v_marked := COALESCE((v_item ->> 'is_marked_for_review')::boolean, false);

    IF v_opt IS NOT NULL AND v_opt NOT IN ('A', 'B', 'C', 'D') THEN
      CONTINUE;
    END IF;

    SELECT EXISTS (
      SELECT 1
      FROM jsonb_array_elements(p_attempt.question_order) AS elem
      WHERE (elem ->> 'question_id')::uuid = v_q_id
    ) INTO v_valid;

    IF v_valid THEN
      INSERT INTO public.student_answers (
        attempt_id,
        question_id,
        selected_option,
        is_marked_for_review,
        answered_at
      )
      VALUES (
        p_attempt.id,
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

  IF v_synced > 0 THEN
    UPDATE public.quiz_attempts
    SET last_saved_at = now()
    WHERE id = p_attempt.id;
  END IF;

  RETURN v_synced;
END;
$$;

-- ----------------------------------------------------------------------------
-- 6. Internal helper: insert deduplicated event & evaluate termination gate
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._process_security_event_internal(
  p_session public.exam_security_sessions,
  p_attempt public.quiz_attempts,
  p_event_type text,
  p_event_key text,
  p_details jsonb DEFAULT '{}'::jsonb,
  p_occurred_at timestamptz DEFAULT now()
)
RETURNS TABLE (
  updated_session public.exam_security_sessions,
  updated_attempt public.quiz_attempts,
  was_duplicate boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_session public.exam_security_sessions%ROWTYPE := p_session;
  v_attempt public.quiz_attempts%ROWTYPE := p_attempt;
  v_clean_type text := lower(trim(COALESCE(p_event_type, '')));
  v_clean_key text := NULLIF(trim(COALESCE(p_event_key, '')), '');
  v_is_tab_strike boolean := false;
  v_is_fs_strike boolean := false;
  v_next_tab integer := v_session.tab_violation_count;
  v_next_fs integer := v_session.fullscreen_violation_count;
  v_next_total integer := v_session.total_violation_count;
  v_next_stage integer := v_session.warning_stage;
  v_next_status text := v_session.security_status;
  v_should_terminate boolean := false;
  v_reason text := v_session.termination_reason;
  v_warning_num integer := 0;
  v_inserted_event_id uuid;
  v_now timestamptz := COALESCE(p_occurred_at, now());
  v_final_submit_time timestamptz;
BEGIN
  IF v_clean_key IS NULL THEN
    v_clean_key := gen_random_uuid()::text;
  END IF;

  -- If already terminated or submitted, keep existing state locked cleanly
  IF v_attempt.status <> 'in_progress' OR v_session.is_terminated THEN
    updated_session := v_session;
    updated_attempt := v_attempt;
    was_duplicate := false;
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_clean_type NOT IN (
    'session_started',
    'page_refresh_resume',
    'tab_switch',
    'window_blur',
    'visibility_hidden',
    'window_minimize',
    'fullscreen_exit',
    'fullscreen_restored',
    'restricted_shortcut',
    'clipboard_attempt',
    'context_menu_attempt',
    'devtools_suspect',
    'navigation_attempt',
    'duplicate_tab_blocked',
    'exam_terminated'
  ) THEN
    RAISE EXCEPTION 'Invalid security event type: %', v_clean_type;
  END IF;

  v_is_tab_strike := v_clean_type IN ('tab_switch', 'window_blur', 'visibility_hidden', 'window_minimize');
  v_is_fs_strike := (v_clean_type = 'fullscreen_exit');

  IF v_is_tab_strike THEN
    v_next_tab := v_next_tab + 1;
    v_next_total := v_next_total + 1;
    v_next_stage := GREATEST(v_next_stage, v_next_tab);
    v_warning_num := v_next_tab;

    IF v_next_tab > v_session.max_tab_violations THEN
      v_should_terminate := true;
      v_reason := 'Exceeded Maximum Tab-Switching Violations';
      v_next_status := 'terminated';
    ELSIF v_next_tab = 1 THEN
      v_next_status := CASE WHEN v_next_status = 'final_warning_2' THEN 'final_warning_2' ELSE 'warned_1' END;
    ELSIF v_next_tab >= 2 THEN
      v_next_status := 'final_warning_2';
    END IF;
  ELSIF v_is_fs_strike THEN
    v_next_fs := v_next_fs + 1;
    v_next_total := v_next_total + 1;
    v_warning_num := v_next_fs;

    IF v_next_fs > v_session.max_fullscreen_violations THEN
      v_should_terminate := true;
      v_reason := 'Exceeded Maximum Fullscreen Exit Violations';
      v_next_status := 'terminated';
      v_next_stage := GREATEST(v_next_stage, 3);
    ELSIF v_next_fs = v_session.max_fullscreen_violations THEN
      v_next_status := 'final_warning_2';
      v_next_stage := GREATEST(v_next_stage, 2);
    ELSE
      v_next_status := CASE WHEN v_next_status = 'final_warning_2' THEN 'final_warning_2' ELSE 'warned_1' END;
      v_next_stage := GREATEST(v_next_stage, 1);
    END IF;
  ELSIF v_clean_type IN (
    'restricted_shortcut',
    'clipboard_attempt',
    'context_menu_attempt',
    'devtools_suspect',
    'navigation_attempt',
    'duplicate_tab_blocked'
  ) THEN
    v_next_total := v_next_total + 1;
  END IF;

  INSERT INTO public.exam_security_events (
    security_session_id,
    attempt_id,
    student_id,
    exam_schedule_id,
    event_key,
    event_type,
    counts_as_tab_strike,
    counts_as_fullscreen_strike,
    warning_number,
    details,
    occurred_at
  )
  VALUES (
    v_session.id,
    v_attempt.id,
    v_attempt.student_id,
    v_attempt.exam_schedule_id,
    v_clean_key,
    v_clean_type,
    v_is_tab_strike,
    v_is_fs_strike,
    v_warning_num,
    COALESCE(p_details, '{}'::jsonb),
    v_now
  )
  ON CONFLICT ON CONSTRAINT uq_exam_security_event_key DO NOTHING
  RETURNING id INTO v_inserted_event_id;

  IF v_inserted_event_id IS NULL THEN
    -- Exact duplicate event key ignored cleanly (no double increment)
    updated_session := v_session;
    updated_attempt := v_attempt;
    was_duplicate := true;
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_should_terminate THEN
    v_final_submit_time := LEAST(now(), v_attempt.deadline_at);

    UPDATE public.exam_security_sessions
    SET
      tab_violation_count = v_next_tab,
      fullscreen_violation_count = v_next_fs,
      total_violation_count = v_next_total,
      warning_stage = GREATEST(v_next_stage, 3),
      security_status = 'terminated',
      is_terminated = true,
      termination_reason = v_reason,
      terminated_at = now(),
      last_heartbeat_at = now()
    WHERE id = v_session.id
    RETURNING * INTO v_session;

    INSERT INTO public.exam_security_events (
      security_session_id,
      attempt_id,
      student_id,
      exam_schedule_id,
      event_key,
      event_type,
      counts_as_tab_strike,
      counts_as_fullscreen_strike,
      warning_number,
      details,
      occurred_at
    )
    VALUES (
      v_session.id,
      v_attempt.id,
      v_attempt.student_id,
      v_attempt.exam_schedule_id,
      'term_' || v_inserted_event_id::text,
      'exam_terminated',
      false,
      false,
      v_warning_num,
      jsonb_build_object(
        'reason', v_reason,
        'tab_violation_count', v_next_tab,
        'fullscreen_violation_count', v_next_fs,
        'triggered_by_event', v_clean_type
      ),
      now()
    )
    ON CONFLICT ON CONSTRAINT uq_exam_security_event_key DO NOTHING;

    -- Persist termination into existing automatic evaluation & submission workflow
    UPDATE public.quiz_attempts
    SET
      status = 'auto_submitted',
      submitted_at = v_final_submit_time,
      last_saved_at = now()
    WHERE id = v_attempt.id
      AND status = 'in_progress'
    RETURNING * INTO v_attempt;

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
      'exam_security_terminated',
      'quiz_attempts',
      v_attempt.id,
      jsonb_build_object('status', 'in_progress'),
      jsonb_build_object(
        'status', 'auto_submitted',
        'tab_violation_count', v_next_tab,
        'fullscreen_violation_count', v_next_fs,
        'termination_reason', v_reason
      ),
      v_reason
    );
  ELSE
    UPDATE public.exam_security_sessions
    SET
      tab_violation_count = v_next_tab,
      fullscreen_violation_count = v_next_fs,
      total_violation_count = v_next_total,
      warning_stage = v_next_stage,
      security_status = v_next_status,
      last_heartbeat_at = now()
    WHERE id = v_session.id
    RETURNING * INTO v_session;
  END IF;

  updated_session := v_session;
  updated_attempt := v_attempt;
  was_duplicate := false;
  RETURN NEXT;
END;
$$;

-- ----------------------------------------------------------------------------
-- 7. Student RPCs (Server-Authoritative Init, Record, Batch Sync, Lock Check)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.student_init_exam_security_session(
  p_attempt_id uuid,
  p_client_token text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_student_id uuid := public.current_student_id();
  v_attempt public.quiz_attempts%ROWTYPE;
  v_policy public.exam_security_policies%ROWTYPE;
  v_session public.exam_security_sessions%ROWTYPE;
  v_max_tab integer := 2;
  v_max_fs integer := 2;
  v_req_fs boolean := true;
  v_enable_dev boolean := true;
  v_token text := NULLIF(trim(COALESCE(p_client_token, '')), '');
  v_is_refresh boolean := false;
  v_event_key text;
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

  SELECT *
  INTO v_policy
  FROM public.exam_security_policies
  WHERE exam_schedule_id = v_attempt.exam_schedule_id;

  IF FOUND THEN
    v_max_tab := COALESCE(v_policy.max_tab_violations, 2);
    v_max_fs := COALESCE(v_policy.max_fullscreen_violations, 2);
    v_req_fs := COALESCE(v_policy.require_fullscreen, true);
    v_enable_dev := COALESCE(v_policy.enable_devtools_guard, true);
  END IF;

  SELECT *
  INTO v_session
  FROM public.exam_security_sessions
  WHERE attempt_id = v_attempt.id
  FOR UPDATE;

  IF NOT FOUND THEN
    INSERT INTO public.exam_security_sessions (
      attempt_id,
      assignment_id,
      student_id,
      exam_schedule_id,
      max_tab_violations,
      max_fullscreen_violations,
      security_status,
      active_client_token,
      last_heartbeat_at
    )
    VALUES (
      v_attempt.id,
      v_attempt.assignment_id,
      v_student_id,
      v_attempt.exam_schedule_id,
      v_max_tab,
      v_max_fs,
      CASE WHEN v_attempt.status = 'in_progress' THEN 'monitoring' ELSE 'completed_clean' END,
      v_token,
      now()
    )
    RETURNING * INTO v_session;

    INSERT INTO public.exam_security_events (
      security_session_id,
      attempt_id,
      student_id,
      exam_schedule_id,
      event_key,
      event_type,
      details
    )
    VALUES (
      v_session.id,
      v_attempt.id,
      v_student_id,
      v_attempt.exam_schedule_id,
      'init_' || v_attempt.id::text,
      'session_started',
      jsonb_build_object('client_token', v_token)
    )
    ON CONFLICT ON CONSTRAINT uq_exam_security_event_key DO NOTHING;
  ELSE
    v_is_refresh := (v_attempt.status = 'in_progress' AND NOT v_session.is_terminated);

    UPDATE public.exam_security_sessions
    SET
      active_client_token = COALESCE(v_token, active_client_token),
      last_heartbeat_at = now()
    WHERE id = v_session.id
    RETURNING * INTO v_session;

    IF v_is_refresh THEN
      v_event_key := 'refresh_' || COALESCE(v_token, 'anon') || '_' || floor(extract(epoch FROM now()) / 3)::text;
      INSERT INTO public.exam_security_events (
        security_session_id,
        attempt_id,
        student_id,
        exam_schedule_id,
        event_key,
        event_type,
        details
      )
      VALUES (
        v_session.id,
        v_attempt.id,
        v_student_id,
        v_attempt.exam_schedule_id,
        v_event_key,
        'page_refresh_resume',
        jsonb_build_object(
          'tab_violation_count', v_session.tab_violation_count,
          'fullscreen_violation_count', v_session.fullscreen_violation_count
        )
      )
      ON CONFLICT ON CONSTRAINT uq_exam_security_event_key DO NOTHING;
    END IF;
  END IF;

  RETURN public._serialize_exam_security_state(
    v_session,
    v_attempt,
    v_req_fs,
    v_enable_dev,
    false
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.student_record_exam_security_event(
  p_attempt_id uuid,
  p_event_type text,
  p_event_key text,
  p_details jsonb DEFAULT '{}'::jsonb,
  p_client_token text DEFAULT NULL,
  p_pending_answers jsonb DEFAULT '[]'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_student_id uuid := public.current_student_id();
  v_attempt public.quiz_attempts%ROWTYPE;
  v_session public.exam_security_sessions%ROWTYPE;
  v_policy public.exam_security_policies%ROWTYPE;
  v_req_fs boolean := true;
  v_enable_dev boolean := true;
  v_res RECORD;
  v_dup boolean := false;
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

  SELECT *
  INTO v_policy
  FROM public.exam_security_policies
  WHERE exam_schedule_id = v_attempt.exam_schedule_id;

  IF FOUND THEN
    v_req_fs := COALESCE(v_policy.require_fullscreen, true);
    v_enable_dev := COALESCE(v_policy.enable_devtools_guard, true);
  END IF;

  -- Ensure security session exists even if an early violation happens
  PERFORM public.student_init_exam_security_session(p_attempt_id, p_client_token);

  SELECT *
  INTO v_session
  FROM public.exam_security_sessions
  WHERE attempt_id = v_attempt.id
  FOR UPDATE;

  -- Always save pending answers first while attempt is still active
  IF v_attempt.status = 'in_progress' AND NOT v_session.is_terminated THEN
    PERFORM public._flush_attempt_answers_internal(v_attempt, p_pending_answers);
    SELECT * INTO v_attempt FROM public.quiz_attempts WHERE id = v_attempt.id FOR UPDATE;
  END IF;

  SELECT *
  INTO v_res
  FROM public._process_security_event_internal(
    v_session,
    v_attempt,
    p_event_type,
    p_event_key,
    p_details,
    now()
  );

  v_session := v_res.updated_session;
  v_attempt := v_res.updated_attempt;
  v_dup := COALESCE(v_res.was_duplicate, false);

  RETURN public._serialize_exam_security_state(
    v_session,
    v_attempt,
    v_req_fs,
    v_enable_dev,
    v_dup
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.student_sync_exam_security_events(
  p_attempt_id uuid,
  p_events jsonb,
  p_pending_answers jsonb DEFAULT '[]'::jsonb,
  p_client_token text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_student_id uuid := public.current_student_id();
  v_attempt public.quiz_attempts%ROWTYPE;
  v_session public.exam_security_sessions%ROWTYPE;
  v_policy public.exam_security_policies%ROWTYPE;
  v_req_fs boolean := true;
  v_enable_dev boolean := true;
  v_ev jsonb;
  v_res RECORD;
  v_occ timestamptz;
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

  SELECT *
  INTO v_policy
  FROM public.exam_security_policies
  WHERE exam_schedule_id = v_attempt.exam_schedule_id;

  IF FOUND THEN
    v_req_fs := COALESCE(v_policy.require_fullscreen, true);
    v_enable_dev := COALESCE(v_policy.enable_devtools_guard, true);
  END IF;

  PERFORM public.student_init_exam_security_session(p_attempt_id, p_client_token);

  SELECT *
  INTO v_session
  FROM public.exam_security_sessions
  WHERE attempt_id = v_attempt.id
  FOR UPDATE;

  -- Save any locally queued answers BEFORE processing termination events
  IF v_attempt.status = 'in_progress' AND NOT v_session.is_terminated THEN
    PERFORM public._flush_attempt_answers_internal(v_attempt, p_pending_answers);
    SELECT * INTO v_attempt FROM public.quiz_attempts WHERE id = v_attempt.id FOR UPDATE;
  END IF;

  IF p_events IS NOT NULL AND jsonb_typeof(p_events) = 'array' THEN
    FOR v_ev IN SELECT * FROM jsonb_array_elements(p_events)
    LOOP
      EXIT WHEN v_attempt.status <> 'in_progress' OR v_session.is_terminated;

      BEGIN
        v_occ := COALESCE((v_ev ->> 'occurred_at')::timestamptz, now());
      EXCEPTION WHEN others THEN
        v_occ := now();
      END;

      SELECT *
      INTO v_res
      FROM public._process_security_event_internal(
        v_session,
        v_attempt,
        v_ev ->> 'event_type',
        v_ev ->> 'event_key',
        COALESCE(v_ev -> 'details', '{}'::jsonb),
        v_occ
      );

      v_session := v_res.updated_session;
      v_attempt := v_res.updated_attempt;
    END LOOP;
  END IF;

  RETURN public._serialize_exam_security_state(
    v_session,
    v_attempt,
    v_req_fs,
    v_enable_dev,
    false
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.student_get_assignment_security_lock(
  p_assignment_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_student_id uuid := public.current_student_id();
  v_session public.exam_security_sessions%ROWTYPE;
BEGIN
  IF v_student_id IS NULL OR NOT public.is_approved_student() THEN
    RETURN jsonb_build_object('is_terminated', false);
  END IF;

  SELECT ess.*
  INTO v_session
  FROM public.exam_security_sessions ess
  JOIN public.quiz_attempts qa ON qa.id = ess.attempt_id
  WHERE ess.assignment_id = p_assignment_id
    AND ess.student_id = v_student_id
  ORDER BY qa.attempt_number DESC
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('is_terminated', false);
  END IF;

  RETURN jsonb_build_object(
    'is_terminated', v_session.is_terminated,
    'termination_reason', v_session.termination_reason,
    'terminated_at', v_session.terminated_at,
    'tab_violation_count', v_session.tab_violation_count,
    'max_tab_violations', v_session.max_tab_violations,
    'fullscreen_violation_count', v_session.fullscreen_violation_count,
    'max_fullscreen_violations', v_session.max_fullscreen_violations
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 8. Staff / Admin Security Policy & Real-Time Monitoring RPCs
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_get_exam_security_policy(
  p_exam_schedule_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_policy public.exam_security_policies%ROWTYPE;
BEGIN
  IF NOT public.is_staff() THEN
    RAISE EXCEPTION 'Unauthorized: staff access required.';
  END IF;

  SELECT *
  INTO v_policy
  FROM public.exam_security_policies
  WHERE exam_schedule_id = p_exam_schedule_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'exam_schedule_id', p_exam_schedule_id,
      'max_tab_violations', 2,
      'max_fullscreen_violations', 2,
      'require_fullscreen', true,
      'enable_devtools_guard', true,
      'is_default', true
    );
  END IF;

  RETURN jsonb_build_object(
    'id', v_policy.id,
    'exam_schedule_id', v_policy.exam_schedule_id,
    'max_tab_violations', v_policy.max_tab_violations,
    'max_fullscreen_violations', v_policy.max_fullscreen_violations,
    'require_fullscreen', v_policy.require_fullscreen,
    'enable_devtools_guard', v_policy.enable_devtools_guard,
    'is_default', false,
    'updated_at', v_policy.updated_at
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_upsert_exam_security_policy(
  p_exam_schedule_id uuid,
  p_max_tab_violations integer DEFAULT 2,
  p_max_fullscreen_violations integer DEFAULT 2,
  p_require_fullscreen boolean DEFAULT true,
  p_enable_devtools_guard boolean DEFAULT true
)
RETURNS public.exam_security_policies
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row public.exam_security_policies%ROWTYPE;
  v_max_tab integer := GREATEST(1, LEAST(10, COALESCE(p_max_tab_violations, 2)));
  v_max_fs integer := GREATEST(1, LEAST(10, COALESCE(p_max_fullscreen_violations, 2)));
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Unauthorized: administrator role required to modify security thresholds.';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.exam_schedules WHERE id = p_exam_schedule_id) THEN
    RAISE EXCEPTION 'Examination schedule not found.';
  END IF;

  INSERT INTO public.exam_security_policies (
    exam_schedule_id,
    max_tab_violations,
    max_fullscreen_violations,
    require_fullscreen,
    enable_devtools_guard,
    updated_by
  )
  VALUES (
    p_exam_schedule_id,
    v_max_tab,
    v_max_fs,
    COALESCE(p_require_fullscreen, true),
    COALESCE(p_enable_devtools_guard, true),
    auth.uid()
  )
  ON CONFLICT (exam_schedule_id)
  DO UPDATE SET
    max_tab_violations = EXCLUDED.max_tab_violations,
    max_fullscreen_violations = EXCLUDED.max_fullscreen_violations,
    require_fullscreen = EXCLUDED.require_fullscreen,
    enable_devtools_guard = EXCLUDED.enable_devtools_guard,
    updated_by = auth.uid(),
    updated_at = now()
  RETURNING * INTO v_row;

  -- Synchronize limits on any currently in-progress security sessions for this exam
  UPDATE public.exam_security_sessions
  SET
    max_tab_violations = v_max_tab,
    max_fullscreen_violations = v_max_fs,
    updated_at = now()
  WHERE exam_schedule_id = p_exam_schedule_id
    AND is_terminated = false;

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
    'exam_security_policy_updated',
    'exam_security_policies',
    v_row.id,
    jsonb_build_object(
      'exam_schedule_id', p_exam_schedule_id,
      'max_tab_violations', v_max_tab,
      'max_fullscreen_violations', v_max_fs,
      'require_fullscreen', COALESCE(p_require_fullscreen, true),
      'enable_devtools_guard', COALESCE(p_enable_devtools_guard, true)
    ),
    'Configured dynamic exam security policy'
  );

  RETURN v_row;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_get_security_overview(
  p_exam_schedule_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_active_exams integer := 0;
  v_active_attempts integer := 0;
  v_total_sessions integer := 0;
  v_warned_sessions integer := 0;
  v_terminated_sessions integer := 0;
  v_total_violations bigint := 0;
  v_total_tab_switches bigint := 0;
  v_total_fs_exits bigint := 0;
BEGIN
  IF NOT public.is_staff() THEN
    RAISE EXCEPTION 'Unauthorized: staff access required.';
  END IF;

  SELECT count(*)::integer
  INTO v_active_exams
  FROM public.exam_schedules es
  WHERE es.is_available = true
    AND now() BETWEEN es.starts_at AND es.ends_at
    AND (p_exam_schedule_id IS NULL OR es.id = p_exam_schedule_id);

  SELECT
    count(*) FILTER (WHERE qa.status = 'in_progress')::integer,
    count(*)::integer,
    count(*) FILTER (WHERE ess.security_status IN ('warned_1', 'final_warning_2'))::integer,
    count(*) FILTER (WHERE ess.is_terminated = true)::integer,
    COALESCE(sum(ess.total_violation_count), 0)::bigint,
    COALESCE(sum(ess.tab_violation_count), 0)::bigint,
    COALESCE(sum(ess.fullscreen_violation_count), 0)::bigint
  INTO
    v_active_attempts,
    v_total_sessions,
    v_warned_sessions,
    v_terminated_sessions,
    v_total_violations,
    v_total_tab_switches,
    v_total_fs_exits
  FROM public.exam_security_sessions ess
  JOIN public.quiz_attempts qa ON qa.id = ess.attempt_id
  WHERE (p_exam_schedule_id IS NULL OR ess.exam_schedule_id = p_exam_schedule_id);

  RETURN jsonb_build_object(
    'active_exams_count', v_active_exams,
    'active_attempts_count', v_active_attempts,
    'monitored_sessions_count', v_total_sessions,
    'warned_sessions_count', v_warned_sessions,
    'terminated_count', v_terminated_sessions,
    'total_violations_count', v_total_violations,
    'total_tab_switches', v_total_tab_switches,
    'total_fullscreen_exits', v_total_fs_exits
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_get_security_monitor_rows(
  p_exam_schedule_id uuid DEFAULT NULL,
  p_status_filter text DEFAULT 'all',
  p_search text DEFAULT NULL
)
RETURNS TABLE (
  security_session_id uuid,
  attempt_id uuid,
  assignment_id uuid,
  student_id uuid,
  roll_number text,
  full_name text,
  exam_schedule_id uuid,
  exam_title text,
  quiz_set_title text,
  attempt_status text,
  security_status text,
  tab_violation_count integer,
  max_tab_violations integer,
  fullscreen_violation_count integer,
  max_fullscreen_violations integer,
  total_violation_count integer,
  warning_stage integer,
  is_terminated boolean,
  termination_reason text,
  terminated_at timestamptz,
  last_heartbeat_at timestamptz,
  started_at timestamptz,
  submitted_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_filter text := lower(trim(COALESCE(p_status_filter, 'all')));
  v_search text := NULLIF(trim(COALESCE(p_search, '')), '');
BEGIN
  IF NOT public.is_staff() THEN
    RAISE EXCEPTION 'Unauthorized: staff access required.';
  END IF;

  RETURN QUERY
  SELECT
    ess.id AS security_session_id,
    ess.attempt_id,
    ess.assignment_id,
    s.id AS student_id,
    s.roll_number,
    s.full_name,
    es.id AS exam_schedule_id,
    es.title AS exam_title,
    qs.title AS quiz_set_title,
    qa.status AS attempt_status,
    ess.security_status,
    ess.tab_violation_count,
    ess.max_tab_violations,
    ess.fullscreen_violation_count,
    ess.max_fullscreen_violations,
    ess.total_violation_count,
    ess.warning_stage,
    ess.is_terminated,
    ess.termination_reason,
    ess.terminated_at,
    ess.last_heartbeat_at,
    qa.started_at,
    qa.submitted_at
  FROM public.exam_security_sessions ess
  JOIN public.quiz_attempts qa ON qa.id = ess.attempt_id
  JOIN public.students s ON s.id = ess.student_id
  JOIN public.exam_schedules es ON es.id = ess.exam_schedule_id
  JOIN public.quiz_sets qs ON qs.id = qa.quiz_set_id
  WHERE (p_exam_schedule_id IS NULL OR ess.exam_schedule_id = p_exam_schedule_id)
    AND (
      v_filter = 'all'
      OR (v_filter = 'active' AND qa.status = 'in_progress')
      OR (v_filter = 'warned' AND ess.security_status IN ('warned_1', 'final_warning_2'))
      OR (v_filter = 'terminated' AND ess.is_terminated = true)
      OR (v_filter = 'clean' AND ess.total_violation_count = 0 AND ess.is_terminated = false)
    )
    AND (
      v_search IS NULL
      OR s.roll_number ILIKE '%' || v_search || '%'
      OR s.full_name ILIKE '%' || v_search || '%'
      OR es.title ILIKE '%' || v_search || '%'
    )
  ORDER BY
    ess.is_terminated DESC,
    ess.total_violation_count DESC,
    ess.updated_at DESC;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_get_attempt_security_events(
  p_attempt_id uuid
)
RETURNS TABLE (
  event_id uuid,
  event_type text,
  counts_as_tab_strike boolean,
  counts_as_fullscreen_strike boolean,
  warning_number integer,
  details jsonb,
  occurred_at timestamptz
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
    ese.id AS event_id,
    ese.event_type,
    ese.counts_as_tab_strike,
    ese.counts_as_fullscreen_strike,
    ese.warning_number,
    ese.details,
    ese.occurred_at
  FROM public.exam_security_events ese
  WHERE ese.attempt_id = p_attempt_id
  ORDER BY ese.occurred_at DESC, ese.created_at DESC;
END;
$$;

-- ----------------------------------------------------------------------------
-- 9. Lock Down Function Permissions Strictly
-- ----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public._serialize_exam_security_state(public.exam_security_sessions, public.quiz_attempts, boolean, boolean, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._flush_attempt_answers_internal(public.quiz_attempts, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._process_security_event_internal(public.exam_security_sessions, public.quiz_attempts, text, text, jsonb, timestamptz) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.student_init_exam_security_session(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.student_record_exam_security_event(uuid, text, text, jsonb, text, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.student_sync_exam_security_events(uuid, jsonb, jsonb, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.student_get_assignment_security_lock(uuid) TO authenticated;

GRANT EXECUTE ON FUNCTION public.admin_get_exam_security_policy(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_upsert_exam_security_policy(uuid, integer, integer, boolean, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_get_security_overview(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_get_security_monitor_rows(uuid, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_get_attempt_security_events(uuid) TO authenticated;
