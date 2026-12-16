-- ============================================================================
-- Additive Migration 016: Enterprise-Grade Dynamic Exam Security (Phase 2)
-- Layers purely additively onto Migration 015 without altering core tables,
-- authentication, question generation, timers, or result evaluation.
-- Adds:
--   1. Extended anti-cheating policy controls & session integrity columns
--   2. Immutable audit protection trigger on exam_security_events
--   3. Server-side rate limiting & session hijack / duplicate device blocking
--   4. Real-time admin security alerts (deduplicated) + repeated auth failures log
--   5. Network interruption grace-period tracking & AI advisory risk storage
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Additive Columns on Existing Security Policy & Session Tables
-- ----------------------------------------------------------------------------
ALTER TABLE public.exam_security_policies
  ADD COLUMN IF NOT EXISTS allow_navigation_restrictions boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS allow_clipboard_restrictions boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS session_idle_timeout_minutes integer NOT NULL DEFAULT 15 CHECK (session_idle_timeout_minutes >= 2 AND session_idle_timeout_minutes <= 180),
  ADD COLUMN IF NOT EXISTS network_grace_period_seconds integer NOT NULL DEFAULT 120 CHECK (network_grace_period_seconds >= 15 AND network_grace_period_seconds <= 900),
  ADD COLUMN IF NOT EXISTS auto_submit_on_violation boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS suspicious_activity_threshold integer NOT NULL DEFAULT 4 CHECK (suspicious_activity_threshold >= 1 AND suspicious_activity_threshold <= 25),
  ADD COLUMN IF NOT EXISTS retention_days integer NOT NULL DEFAULT 180 CHECK (retention_days >= 30 AND retention_days <= 3650);

ALTER TABLE public.exam_security_sessions
  ADD COLUMN IF NOT EXISTS session_signature text,
  ADD COLUMN IF NOT EXISTS device_fingerprint text,
  ADD COLUMN IF NOT EXISTS browser_capabilities jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS session_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS concurrent_block_count integer NOT NULL DEFAULT 0 CHECK (concurrent_block_count >= 0),
  ADD COLUMN IF NOT EXISTS network_interruptions_count integer NOT NULL DEFAULT 0 CHECK (network_interruptions_count >= 0),
  ADD COLUMN IF NOT EXISTS last_network_lost_at timestamptz,
  ADD COLUMN IF NOT EXISTS tamper_attempt_count integer NOT NULL DEFAULT 0 CHECK (tamper_attempt_count >= 0),
  ADD COLUMN IF NOT EXISTS ai_risk_level text NOT NULL DEFAULT 'LOW' CHECK (ai_risk_level IN ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL')),
  ADD COLUMN IF NOT EXISTS ai_risk_score integer NOT NULL DEFAULT 0 CHECK (ai_risk_score >= 0 AND ai_risk_score <= 100),
  ADD COLUMN IF NOT EXISTS ai_risk_summary text,
  ADD COLUMN IF NOT EXISTS ai_analyzed_at timestamptz;

-- Expand allowed security event types cleanly while preserving all Phase 1 event names
ALTER TABLE public.exam_security_events
  DROP CONSTRAINT IF EXISTS exam_security_events_event_type_check;

ALTER TABLE public.exam_security_events
  ADD CONSTRAINT exam_security_events_event_type_check CHECK (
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
      'exam_terminated',
      'network_disconnected',
      'network_reconnected',
      'concurrent_session_rejected',
      'session_hijack_blocked',
      'session_expired',
      'tamper_detected',
      'rate_limit_exceeded',
      'unsupported_browser_warning',
      'automation_suspect',
      'auth_failure'
    )
  );

-- ----------------------------------------------------------------------------
-- 2. Phase 2 Security Tables (Alerts, Rate Limits, Auth Security Events)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.exam_security_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_schedule_id uuid REFERENCES public.exam_schedules(id) ON DELETE CASCADE,
  attempt_id uuid REFERENCES public.quiz_attempts(id) ON DELETE CASCADE,
  student_id uuid REFERENCES public.students(id) ON DELETE CASCADE,
  alert_type text NOT NULL CHECK (
    alert_type IN (
      'repeated_tab_switching',
      'exam_terminated',
      'unauthorized_session_access',
      'suspicious_api_activity',
      'potential_tampering',
      'auth_failure',
      'high_risk_behavior'
    )
  ),
  severity text NOT NULL DEFAULT 'warning' CHECK (severity IN ('info', 'warning', 'high', 'critical')),
  title text NOT NULL,
  message text NOT NULL,
  alert_dedupe_key text NOT NULL,
  status text NOT NULL DEFAULT 'unread' CHECK (status IN ('unread', 'acknowledged', 'resolved')),
  acknowledged_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  acknowledged_at timestamptz,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_exam_security_alert_dedupe UNIQUE (alert_dedupe_key)
);

CREATE TABLE IF NOT EXISTS public.exam_security_rate_limits (
  bucket_key text PRIMARY KEY,
  window_started_at timestamptz NOT NULL DEFAULT now(),
  request_count integer NOT NULL DEFAULT 1,
  blocked_count integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.exam_auth_security_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  identifier_hint text NOT NULL,
  portal_type text NOT NULL DEFAULT 'student' CHECK (portal_type IN ('student', 'admin')),
  incident_type text NOT NULL DEFAULT 'failed_login',
  attempt_count integer NOT NULL DEFAULT 1,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  occurred_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_exam_sec_alerts_status_time
  ON public.exam_security_alerts (status, severity, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_exam_sec_alerts_schedule
  ON public.exam_security_alerts (exam_schedule_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_exam_auth_sec_events_hint
  ON public.exam_auth_security_events (identifier_hint, occurred_at DESC);

DROP TRIGGER IF EXISTS trg_exam_security_alerts_updated_at ON public.exam_security_alerts;
CREATE TRIGGER trg_exam_security_alerts_updated_at
  BEFORE UPDATE ON public.exam_security_alerts
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- Strict Row Level Security on all new Phase 2 tables
ALTER TABLE public.exam_security_alerts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.exam_security_rate_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.exam_auth_security_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS exam_sec_alerts_staff_read ON public.exam_security_alerts;
CREATE POLICY exam_sec_alerts_staff_read
  ON public.exam_security_alerts
  FOR SELECT
  TO authenticated
  USING (public.is_staff());

DROP POLICY IF EXISTS exam_sec_alerts_staff_update ON public.exam_security_alerts;
CREATE POLICY exam_sec_alerts_staff_update
  ON public.exam_security_alerts
  FOR UPDATE
  TO authenticated
  USING (public.is_staff())
  WITH CHECK (public.is_staff());

DROP POLICY IF EXISTS exam_auth_sec_events_admin_read ON public.exam_auth_security_events;
CREATE POLICY exam_auth_sec_events_admin_read
  ON public.exam_auth_security_events
  FOR SELECT
  TO authenticated
  USING (public.is_admin());

-- Rate limits remain strictly backend-only (no direct SELECT/WRITE policies for clients)

-- ----------------------------------------------------------------------------
-- 3. Immutable Security Event Log Protection Trigger
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.trg_fn_immutable_exam_security_events()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('examtrack.retention_purge', true) = 'on' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Security audit logs are immutable and cannot be modified or deleted.';
END;
$$;

DROP TRIGGER IF EXISTS trg_immutable_exam_security_events ON public.exam_security_events;
CREATE TRIGGER trg_immutable_exam_security_events
  BEFORE UPDATE OR DELETE ON public.exam_security_events
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_fn_immutable_exam_security_events();

-- ----------------------------------------------------------------------------
-- 4. Internal Helpers: Rate Limiter & Deduplicated Admin Alert Emitter
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._check_and_bump_rate_limit(
  p_bucket_key text,
  p_window_seconds integer DEFAULT 10,
  p_max_requests integer DEFAULT 30
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row public.exam_security_rate_limits%ROWTYPE;
BEGIN
  SELECT *
  INTO v_row
  FROM public.exam_security_rate_limits
  WHERE bucket_key = p_bucket_key
  FOR UPDATE;

  IF NOT FOUND THEN
    INSERT INTO public.exam_security_rate_limits (bucket_key, window_started_at, request_count, blocked_count)
    VALUES (p_bucket_key, now(), 1, 0)
    ON CONFLICT (bucket_key) DO NOTHING;
    RETURN true;
  END IF;

  IF now() - v_row.window_started_at > make_interval(secs => p_window_seconds) THEN
    UPDATE public.exam_security_rate_limits
    SET
      window_started_at = now(),
      request_count = 1,
      updated_at = now()
    WHERE bucket_key = p_bucket_key;
    RETURN true;
  END IF;

  IF v_row.request_count >= p_max_requests THEN
    UPDATE public.exam_security_rate_limits
    SET
      blocked_count = blocked_count + 1,
      updated_at = now()
    WHERE bucket_key = p_bucket_key;
    RETURN false;
  END IF;

  UPDATE public.exam_security_rate_limits
  SET
    request_count = request_count + 1,
    updated_at = now()
  WHERE bucket_key = p_bucket_key;
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public._emit_security_alert_internal(
  p_exam_schedule_id uuid,
  p_attempt_id uuid,
  p_student_id uuid,
  p_alert_type text,
  p_severity text,
  p_title text,
  p_message text,
  p_dedupe_key text,
  p_metadata jsonb DEFAULT '{}'::jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.exam_security_alerts (
    exam_schedule_id,
    attempt_id,
    student_id,
    alert_type,
    severity,
    title,
    message,
    alert_dedupe_key,
    metadata
  )
  VALUES (
    p_exam_schedule_id,
    p_attempt_id,
    p_student_id,
    p_alert_type,
    p_severity,
    p_title,
    p_message,
    p_dedupe_key,
    COALESCE(p_metadata, '{}'::jsonb)
  )
  ON CONFLICT ON CONSTRAINT uq_exam_security_alert_dedupe DO NOTHING;
END;
$$;

-- ----------------------------------------------------------------------------
-- 5. Override/Upgrade _serialize & _process Helpers cleanly (preserving Phase 1 contract)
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
    'session_signature', p_session.session_signature,
    'session_expires_at', p_session.session_expires_at,
    'attempt_id', p_session.attempt_id,
    'attempt_status', p_attempt.status,
    'submitted_at', p_attempt.submitted_at,
    'max_tab_violations', p_session.max_tab_violations,
    'max_fullscreen_violations', p_session.max_fullscreen_violations,
    'tab_violation_count', p_session.tab_violation_count,
    'fullscreen_violation_count', p_session.fullscreen_violation_count,
    'total_violation_count', p_session.total_violation_count,
    'network_interruptions_count', p_session.network_interruptions_count,
    'concurrent_block_count', p_session.concurrent_block_count,
    'tamper_attempt_count', p_session.tamper_attempt_count,
    'warning_stage', p_session.warning_stage,
    'security_status', p_session.security_status,
    'is_terminated', p_session.is_terminated,
    'termination_reason', p_session.termination_reason,
    'terminated_at', p_session.terminated_at,
    'require_fullscreen', p_require_fullscreen,
    'enable_devtools_guard', p_enable_devtools_guard,
    'ai_risk_level', p_session.ai_risk_level,
    'ai_risk_score', p_session.ai_risk_score,
    'locked', (p_attempt.status <> 'in_progress' OR p_session.is_terminated),
    'duplicate_ignored', p_duplicate_ignored,
    'server_now', now()
  );
$$;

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
  v_policy public.exam_security_policies%ROWTYPE;
  v_clean_type text := lower(trim(COALESCE(p_event_type, '')));
  v_clean_key text := NULLIF(trim(COALESCE(p_event_key, '')), '');
  v_is_tab_strike boolean := false;
  v_is_fs_strike boolean := false;
  v_next_tab integer := v_session.tab_violation_count;
  v_next_fs integer := v_session.fullscreen_violation_count;
  v_next_total integer := v_session.total_violation_count;
  v_next_net integer := v_session.network_interruptions_count;
  v_next_tamper integer := v_session.tamper_attempt_count;
  v_next_concurrent integer := v_session.concurrent_block_count;
  v_next_stage integer := v_session.warning_stage;
  v_next_status text := v_session.security_status;
  v_should_terminate boolean := false;
  v_auto_submit_enabled boolean := true;
  v_reason text := v_session.termination_reason;
  v_warning_num integer := 0;
  v_inserted_event_id uuid;
  v_now timestamptz := COALESCE(p_occurred_at, now());
  v_final_submit_time timestamptz;
  v_student_label text := '';
BEGIN
  IF v_clean_key IS NULL THEN
    v_clean_key := gen_random_uuid()::text;
  END IF;

  -- Terminal lock check: never mutate after submitted or terminated
  IF v_attempt.status <> 'in_progress' OR v_session.is_terminated THEN
    updated_session := v_session;
    updated_attempt := v_attempt;
    was_duplicate := false;
    RETURN NEXT;
    RETURN;
  END IF;

  SELECT *
  INTO v_policy
  FROM public.exam_security_policies
  WHERE exam_schedule_id = v_attempt.exam_schedule_id;

  IF FOUND THEN
    v_auto_submit_enabled := COALESCE(v_policy.auto_submit_on_violation, true);
  END IF;

  SELECT COALESCE(full_name || ' (' || roll_number || ')', 'Candidate')
  INTO v_student_label
  FROM public.students
  WHERE id = v_attempt.student_id;

  v_is_tab_strike := v_clean_type IN ('tab_switch', 'window_blur', 'visibility_hidden', 'window_minimize');
  v_is_fs_strike := (v_clean_type = 'fullscreen_exit');

  IF v_is_tab_strike THEN
    v_next_tab := v_next_tab + 1;
    v_next_total := v_next_total + 1;
    v_next_stage := GREATEST(v_next_stage, v_next_tab);
    v_warning_num := v_next_tab;

    IF v_next_tab > v_session.max_tab_violations AND v_auto_submit_enabled THEN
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

    IF v_next_fs > v_session.max_fullscreen_violations AND v_auto_submit_enabled THEN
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
  ELSIF v_clean_type = 'network_disconnected' THEN
    -- Ordinary network drops are logged non-punitively (never increment cheating strikes)
    v_next_net := v_next_net + 1;
  ELSIF v_clean_type IN ('concurrent_session_rejected', 'session_hijack_blocked', 'duplicate_tab_blocked') THEN
    v_next_concurrent := v_next_concurrent + 1;
    v_next_total := v_next_total + 1;
  ELSIF v_clean_type IN ('tamper_detected', 'rate_limit_exceeded') THEN
    v_next_tamper := v_next_tamper + 1;
    v_next_total := v_next_total + 1;
  ELSIF v_clean_type IN (
    'restricted_shortcut',
    'clipboard_attempt',
    'context_menu_attempt',
    'devtools_suspect',
    'navigation_attempt',
    'automation_suspect'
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
    updated_session := v_session;
    updated_attempt := v_attempt;
    was_duplicate := true;
    RETURN NEXT;
    RETURN;
  END IF;

  -- Emit deduplicated administrator alerts on key security thresholds
  IF v_is_tab_strike AND v_next_tab >= 2 AND NOT v_should_terminate THEN
    PERFORM public._emit_security_alert_internal(
      v_attempt.exam_schedule_id,
      v_attempt.id,
      v_attempt.student_id,
      'repeated_tab_switching',
      'high',
      'Repeated Tab Switching (' || v_next_tab || '/' || v_session.max_tab_violations || ')',
      v_student_label || ' reached final tab-switching warning (' || v_next_tab || '/' || v_session.max_tab_violations || ').',
      'tab_warn_' || v_attempt.id::text || '_' || v_next_tab::text,
      jsonb_build_object('tab_violation_count', v_next_tab)
    );
  ELSIF v_clean_type IN ('concurrent_session_rejected', 'session_hijack_blocked') THEN
    PERFORM public._emit_security_alert_internal(
      v_attempt.exam_schedule_id,
      v_attempt.id,
      v_attempt.student_id,
      'unauthorized_session_access',
      'high',
      'Unauthorized Concurrent Session Blocked',
      v_student_label || ' had a secondary device/session access attempt rejected.',
      'sess_block_' || v_inserted_event_id::text,
      COALESCE(p_details, '{}'::jsonb)
    );
  ELSIF v_clean_type IN ('tamper_detected', 'rate_limit_exceeded', 'devtools_suspect') THEN
    PERFORM public._emit_security_alert_internal(
      v_attempt.exam_schedule_id,
      v_attempt.id,
      v_attempt.student_id,
      CASE WHEN v_clean_type = 'rate_limit_exceeded' THEN 'suspicious_api_activity' ELSE 'potential_tampering' END,
      'high',
      CASE WHEN v_clean_type = 'rate_limit_exceeded' THEN 'Suspicious API Request Burst' ELSE 'Potential Client Tampering Flagged' END,
      v_student_label || ' triggered ' || v_clean_type || '.',
      'tamper_' || v_attempt.id::text || '_' || v_clean_type || '_' || floor(extract(epoch FROM v_now) / 60)::text,
      COALESCE(p_details, '{}'::jsonb)
    );
  END IF;

  IF v_should_terminate THEN
    v_final_submit_time := LEAST(now(), v_attempt.deadline_at);

    UPDATE public.exam_security_sessions
    SET
      tab_violation_count = v_next_tab,
      fullscreen_violation_count = v_next_fs,
      total_violation_count = v_next_total,
      network_interruptions_count = v_next_net,
      tamper_attempt_count = v_next_tamper,
      concurrent_block_count = v_next_concurrent,
      warning_stage = GREATEST(v_next_stage, 3),
      security_status = 'terminated',
      is_terminated = true,
      termination_reason = v_reason,
      terminated_at = now(),
      ai_risk_level = 'CRITICAL',
      ai_risk_score = 100,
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

    UPDATE public.quiz_attempts
    SET
      status = 'auto_submitted',
      submitted_at = v_final_submit_time,
      last_saved_at = now()
    WHERE id = v_attempt.id
      AND status = 'in_progress'
    RETURNING * INTO v_attempt;

    PERFORM public._emit_security_alert_internal(
      v_attempt.exam_schedule_id,
      v_attempt.id,
      v_attempt.student_id,
      'exam_terminated',
      'critical',
      'Examination Auto-Terminated',
      v_student_label || ' was automatically terminated: ' || v_reason,
      'term_alert_' || v_attempt.id::text,
      jsonb_build_object(
        'termination_reason', v_reason,
        'tab_violation_count', v_next_tab,
        'fullscreen_violation_count', v_next_fs
      )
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
      network_interruptions_count = v_next_net,
      last_network_lost_at = CASE WHEN v_clean_type = 'network_disconnected' THEN v_now ELSE last_network_lost_at END,
      tamper_attempt_count = v_next_tamper,
      concurrent_block_count = v_next_concurrent,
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
-- 6. Session Protection, Network Telemetry, Question Integrity & Auth Incident RPCs
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.student_verify_exam_session(
  p_attempt_id uuid,
  p_client_token text,
  p_device_fingerprint text DEFAULT NULL,
  p_browser_capabilities jsonb DEFAULT '{}'::jsonb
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
  v_timeout_mins integer := 15;
  v_grace_secs integer := 120;
  v_req_fs boolean := true;
  v_enable_dev boolean := true;
  v_clean_token text := NULLIF(trim(COALESCE(p_client_token, '')), '');
  v_clean_fp text := NULLIF(trim(COALESCE(p_device_fingerprint, '')), '');
  v_allowed_rate boolean;
  v_res RECORD;
BEGIN
  IF v_student_id IS NULL OR NOT public.is_approved_student() THEN
    RAISE EXCEPTION 'Unauthorized: approved student session required.';
  END IF;

  v_allowed_rate := public._check_and_bump_rate_limit('verify_' || p_attempt_id::text, 10, 40);
  IF NOT v_allowed_rate THEN
    RAISE EXCEPTION 'Too many rapid session verification requests detected.';
  END IF;

  PERFORM public.student_init_exam_security_session(p_attempt_id, v_clean_token);

  SELECT * INTO v_attempt FROM public.quiz_attempts WHERE id = p_attempt_id AND student_id = v_student_id FOR UPDATE;
  SELECT * INTO v_session FROM public.exam_security_sessions WHERE attempt_id = p_attempt_id FOR UPDATE;
  SELECT * INTO v_policy FROM public.exam_security_policies WHERE exam_schedule_id = v_attempt.exam_schedule_id;

  IF FOUND THEN
    v_timeout_mins := COALESCE(v_policy.session_idle_timeout_minutes, 15);
    v_grace_secs := COALESCE(v_policy.network_grace_period_seconds, 120);
    v_req_fs := COALESCE(v_policy.require_fullscreen, true);
    v_enable_dev := COALESCE(v_policy.enable_devtools_guard, true);
  END IF;

  -- Detect concurrent access from a DIFFERENT device fingerprint while primary session recently active (< 25s)
  IF v_attempt.status = 'in_progress'
     AND NOT v_session.is_terminated
     AND v_session.device_fingerprint IS NOT NULL
     AND v_clean_fp IS NOT NULL
     AND v_session.device_fingerprint <> v_clean_fp
     AND v_session.last_heartbeat_at IS NOT NULL
     AND (now() - v_session.last_heartbeat_at) < interval '25 seconds' THEN

    SELECT *
    INTO v_res
    FROM public._process_security_event_internal(
      v_session,
      v_attempt,
      'session_hijack_blocked',
      'hijack_' || v_clean_fp || '_' || floor(extract(epoch FROM now()) / 5)::text,
      jsonb_build_object('attempted_fingerprint', v_clean_fp, 'active_fingerprint', v_session.device_fingerprint),
      now()
    );
    v_session := v_res.updated_session;

    RETURN jsonb_build_object(
      'authorized', false,
      'reason', 'This examination session is currently active on another device/browser.',
      'state', public._serialize_exam_security_state(v_session, v_attempt, v_req_fs, v_enable_dev, false)
    );
  END IF;

  UPDATE public.exam_security_sessions
  SET
    session_signature = COALESCE(session_signature, replace(gen_random_uuid()::text, '-', '')),
    device_fingerprint = COALESCE(device_fingerprint, v_clean_fp),
    active_client_token = COALESCE(v_clean_token, active_client_token),
    browser_capabilities = CASE
      WHEN p_browser_capabilities IS NOT NULL AND p_browser_capabilities <> '{}'::jsonb
        THEN p_browser_capabilities
      ELSE browser_capabilities
    END,
    session_expires_at = now() + make_interval(mins => v_timeout_mins),
    last_heartbeat_at = now()
  WHERE id = v_session.id
  RETURNING * INTO v_session;

  RETURN jsonb_build_object(
    'authorized', true,
    'network_grace_period_seconds', v_grace_secs,
    'session_idle_timeout_minutes', v_timeout_mins,
    'state', public._serialize_exam_security_state(v_session, v_attempt, v_req_fs, v_enable_dev, false)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.student_verify_question_access(
  p_attempt_id uuid,
  p_question_id uuid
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
  v_valid boolean := false;
  v_res RECORD;
BEGIN
  IF v_student_id IS NULL OR NOT public.is_approved_student() THEN
    RAISE EXCEPTION 'Unauthorized: approved student session required.';
  END IF;

  SELECT * INTO v_attempt
  FROM public.quiz_attempts
  WHERE id = p_attempt_id AND student_id = v_student_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Attempt not found.';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM jsonb_array_elements(v_attempt.question_order) AS elem
    WHERE (elem ->> 'question_id')::uuid = p_question_id
  ) INTO v_valid;

  IF NOT v_valid THEN
    SELECT * INTO v_session FROM public.exam_security_sessions WHERE attempt_id = v_attempt.id FOR UPDATE;
    IF FOUND THEN
      SELECT *
      INTO v_res
      FROM public._process_security_event_internal(
        v_session,
        v_attempt,
        'tamper_detected',
        'q_tamper_' || p_question_id::text || '_' || floor(extract(epoch FROM now()) / 10)::text,
        jsonb_build_object('forged_question_id', p_question_id),
        now()
      );
    END IF;
    RAISE EXCEPTION 'Unauthorized question access: question does not belong to this assigned attempt.';
  END IF;

  RETURN jsonb_build_object('valid', true, 'attempt_id', v_attempt.id, 'question_id', p_question_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.report_auth_security_incident(
  p_identifier_hint text,
  p_portal_type text DEFAULT 'student',
  p_incident_type text DEFAULT 'failed_login',
  p_details jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_hint text := lower(left(trim(COALESCE(p_identifier_hint, 'unknown')), 120));
  v_portal text := CASE WHEN lower(trim(COALESCE(p_portal_type, ''))) = 'admin' THEN 'admin' ELSE 'student' END;
  v_recent_count integer := 0;
  v_allowed boolean;
BEGIN
  v_allowed := public._check_and_bump_rate_limit('auth_inc_' || md5(v_hint), 60, 20);
  IF NOT v_allowed THEN
    RETURN jsonb_build_object('logged', false, 'rate_limited', true);
  END IF;

  INSERT INTO public.exam_auth_security_events (
    identifier_hint,
    portal_type,
    incident_type,
    details
  )
  VALUES (
    v_hint,
    v_portal,
    left(trim(COALESCE(p_incident_type, 'failed_login')), 60),
    COALESCE(p_details, '{}'::jsonb)
  );

  SELECT count(*)::integer
  INTO v_recent_count
  FROM public.exam_auth_security_events
  WHERE identifier_hint = v_hint
    AND occurred_at > now() - interval '15 minutes';

  IF v_recent_count >= 3 THEN
    PERFORM public._emit_security_alert_internal(
      NULL,
      NULL,
      NULL,
      'auth_failure',
      CASE WHEN v_portal = 'admin' THEN 'critical' ELSE 'high' END,
      'Repeated Authentication Failures (' || v_portal || ' portal)',
      v_recent_count || ' failed login attempts detected for identifier "' || v_hint || '" within 15 minutes.',
      'auth_fail_' || md5(v_hint || '_' || v_portal) || '_' || floor(extract(epoch FROM now()) / 600)::text,
      jsonb_build_object('identifier_hint', v_hint, 'portal_type', v_portal, 'recent_count', v_recent_count)
    );
  END IF;

  RETURN jsonb_build_object('logged', true, 'recent_failures', v_recent_count);
END;
$$;

-- ----------------------------------------------------------------------------
-- 7. Extended Admin Policy, Intelligence, Alerts & AI Risk RPCs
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
      'allow_navigation_restrictions', true,
      'allow_clipboard_restrictions', true,
      'session_idle_timeout_minutes', 15,
      'network_grace_period_seconds', 120,
      'auto_submit_on_violation', true,
      'suspicious_activity_threshold', 4,
      'retention_days', 180,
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
    'allow_navigation_restrictions', v_policy.allow_navigation_restrictions,
    'allow_clipboard_restrictions', v_policy.allow_clipboard_restrictions,
    'session_idle_timeout_minutes', v_policy.session_idle_timeout_minutes,
    'network_grace_period_seconds', v_policy.network_grace_period_seconds,
    'auto_submit_on_violation', v_policy.auto_submit_on_violation,
    'suspicious_activity_threshold', v_policy.suspicious_activity_threshold,
    'retention_days', v_policy.retention_days,
    'is_default', false,
    'updated_at', v_policy.updated_at
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_upsert_exam_security_policy_v2(
  p_exam_schedule_id uuid,
  p_max_tab_violations integer DEFAULT 2,
  p_max_fullscreen_violations integer DEFAULT 2,
  p_require_fullscreen boolean DEFAULT true,
  p_enable_devtools_guard boolean DEFAULT true,
  p_allow_navigation_restrictions boolean DEFAULT true,
  p_allow_clipboard_restrictions boolean DEFAULT true,
  p_session_idle_timeout_minutes integer DEFAULT 15,
  p_network_grace_period_seconds integer DEFAULT 120,
  p_auto_submit_on_violation boolean DEFAULT true,
  p_suspicious_activity_threshold integer DEFAULT 4,
  p_retention_days integer DEFAULT 180
)
RETURNS public.exam_security_policies
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row public.exam_security_policies%ROWTYPE;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Unauthorized: administrator role required.';
  END IF;

  PERFORM public.admin_upsert_exam_security_policy(
    p_exam_schedule_id,
    p_max_tab_violations,
    p_max_fullscreen_violations,
    p_require_fullscreen,
    p_enable_devtools_guard
  );

  UPDATE public.exam_security_policies
  SET
    allow_navigation_restrictions = COALESCE(p_allow_navigation_restrictions, true),
    allow_clipboard_restrictions = COALESCE(p_allow_clipboard_restrictions, true),
    session_idle_timeout_minutes = GREATEST(2, LEAST(180, COALESCE(p_session_idle_timeout_minutes, 15))),
    network_grace_period_seconds = GREATEST(15, LEAST(900, COALESCE(p_network_grace_period_seconds, 120))),
    auto_submit_on_violation = COALESCE(p_auto_submit_on_violation, true),
    suspicious_activity_threshold = GREATEST(1, LEAST(25, COALESCE(p_suspicious_activity_threshold, 4))),
    retention_days = GREATEST(30, LEAST(3650, COALESCE(p_retention_days, 180))),
    updated_by = auth.uid(),
    updated_at = now()
  WHERE exam_schedule_id = p_exam_schedule_id
  RETURNING * INTO v_row;

  RETURN v_row;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_get_security_intelligence_summary(
  p_exam_schedule_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_base jsonb;
  v_repeated integer := 0;
  v_network bigint := 0;
  v_duplications bigint := 0;
  v_tamper bigint := 0;
  v_unread_alerts integer := 0;
  v_high_risk integer := 0;
  v_critical_risk integer := 0;
BEGIN
  IF NOT public.is_staff() THEN
    RAISE EXCEPTION 'Unauthorized: staff access required.';
  END IF;

  v_base := public.admin_get_security_overview(p_exam_schedule_id);

  SELECT
    count(*) FILTER (WHERE ess.tab_violation_count >= 2 OR ess.fullscreen_violation_count >= 2)::integer,
    COALESCE(sum(ess.network_interruptions_count), 0)::bigint,
    COALESCE(sum(ess.concurrent_block_count), 0)::bigint,
    COALESCE(sum(ess.tamper_attempt_count), 0)::bigint,
    count(*) FILTER (WHERE ess.ai_risk_level = 'HIGH')::integer,
    count(*) FILTER (WHERE ess.ai_risk_level = 'CRITICAL')::integer
  INTO
    v_repeated,
    v_network,
    v_duplications,
    v_tamper,
    v_high_risk,
    v_critical_risk
  FROM public.exam_security_sessions ess
  WHERE (p_exam_schedule_id IS NULL OR ess.exam_schedule_id = p_exam_schedule_id);

  SELECT count(*)::integer
  INTO v_unread_alerts
  FROM public.exam_security_alerts a
  WHERE a.status = 'unread'
    AND (p_exam_schedule_id IS NULL OR a.exam_schedule_id = p_exam_schedule_id OR a.exam_schedule_id IS NULL);

  RETURN v_base || jsonb_build_object(
    'repeated_violators_count', v_repeated,
    'network_interruptions_total', v_network,
    'session_duplications_total', v_duplications,
    'tamper_attempts_total', v_tamper,
    'unread_alerts_count', v_unread_alerts,
    'high_risk_sessions_count', v_high_risk,
    'critical_risk_sessions_count', v_critical_risk
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_get_security_alerts(
  p_status text DEFAULT 'all',
  p_limit integer DEFAULT 40
)
RETURNS TABLE (
  id uuid,
  exam_schedule_id uuid,
  attempt_id uuid,
  student_id uuid,
  roll_number text,
  student_name text,
  alert_type text,
  severity text,
  title text,
  message text,
  status text,
  metadata jsonb,
  created_at timestamptz,
  acknowledged_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_status text := lower(trim(COALESCE(p_status, 'all')));
BEGIN
  IF NOT public.is_staff() THEN
    RAISE EXCEPTION 'Unauthorized: staff access required.';
  END IF;

  RETURN QUERY
  SELECT
    a.id,
    a.exam_schedule_id,
    a.attempt_id,
    a.student_id,
    s.roll_number,
    s.full_name AS student_name,
    a.alert_type,
    a.severity,
    a.title,
    a.message,
    a.status,
    a.metadata,
    a.created_at,
    a.acknowledged_at
  FROM public.exam_security_alerts a
  LEFT JOIN public.students s ON s.id = a.student_id
  WHERE (v_status = 'all' OR a.status = v_status)
  ORDER BY
    CASE a.status WHEN 'unread' THEN 0 WHEN 'acknowledged' THEN 1 ELSE 2 END,
    CASE a.severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'warning' THEN 2 ELSE 3 END,
    a.created_at DESC
  LIMIT GREATEST(1, LEAST(200, COALESCE(p_limit, 40)));
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_acknowledge_security_alert(
  p_alert_id uuid,
  p_status text DEFAULT 'acknowledged'
)
RETURNS public.exam_security_alerts
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_clean text := lower(trim(COALESCE(p_status, 'acknowledged')));
  v_row public.exam_security_alerts%ROWTYPE;
BEGIN
  IF NOT public.is_staff() THEN
    RAISE EXCEPTION 'Unauthorized: staff access required.';
  END IF;

  IF v_clean NOT IN ('unread', 'acknowledged', 'resolved') THEN
    RAISE EXCEPTION 'Invalid alert status.';
  END IF;

  UPDATE public.exam_security_alerts
  SET
    status = v_clean,
    acknowledged_by = CASE WHEN v_clean IN ('acknowledged', 'resolved') THEN auth.uid() ELSE NULL END,
    acknowledged_at = CASE WHEN v_clean IN ('acknowledged', 'resolved') THEN now() ELSE NULL END,
    updated_at = now()
  WHERE id = p_alert_id
  RETURNING * INTO v_row;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Security alert not found.';
  END IF;

  RETURN v_row;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_save_attempt_ai_risk(
  p_attempt_id uuid,
  p_risk_level text,
  p_risk_score integer,
  p_summary text
)
RETURNS public.exam_security_sessions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_level text := upper(trim(COALESCE(p_risk_level, 'LOW')));
  v_score integer := GREATEST(0, LEAST(100, COALESCE(p_risk_score, 0)));
  v_row public.exam_security_sessions%ROWTYPE;
BEGIN
  IF NOT public.is_staff() THEN
    RAISE EXCEPTION 'Unauthorized: staff access required.';
  END IF;

  IF v_level NOT IN ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL') THEN
    RAISE EXCEPTION 'Invalid risk classification level.';
  END IF;

  -- Preserve confirmed CRITICAL termination lock deterministically
  UPDATE public.exam_security_sessions
  SET
    ai_risk_level = CASE WHEN is_terminated THEN 'CRITICAL' ELSE v_level END,
    ai_risk_score = CASE WHEN is_terminated THEN 100 ELSE v_score END,
    ai_risk_summary = left(trim(COALESCE(p_summary, '')), 1000),
    ai_analyzed_at = now(),
    updated_at = now()
  WHERE attempt_id = p_attempt_id
  RETURNING * INTO v_row;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Security session not found for attempt.';
  END IF;

  RETURN v_row;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_get_security_monitor_rows_v2(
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
  network_interruptions_count integer,
  concurrent_block_count integer,
  tamper_attempt_count integer,
  ai_risk_level text,
  ai_risk_score integer,
  ai_risk_summary text,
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
    ess.id,
    ess.attempt_id,
    ess.assignment_id,
    s.id,
    s.roll_number,
    s.full_name,
    es.id,
    es.title,
    qs.title,
    qa.status,
    ess.security_status,
    ess.tab_violation_count,
    ess.max_tab_violations,
    ess.fullscreen_violation_count,
    ess.max_fullscreen_violations,
    ess.total_violation_count,
    ess.network_interruptions_count,
    ess.concurrent_block_count,
    ess.tamper_attempt_count,
    ess.ai_risk_level,
    ess.ai_risk_score,
    ess.ai_risk_summary,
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
      OR (v_filter = 'high_risk' AND ess.ai_risk_level IN ('HIGH', 'CRITICAL'))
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
    ess.ai_risk_score DESC,
    ess.total_violation_count DESC,
    ess.updated_at DESC;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_apply_security_retention(
  p_exam_schedule_id uuid DEFAULT NULL
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_deleted integer := 0;
  v_days integer := 180;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Unauthorized: administrator role required.';
  END IF;

  IF p_exam_schedule_id IS NOT NULL THEN
    SELECT COALESCE(retention_days, 180)
    INTO v_days
    FROM public.exam_security_policies
    WHERE exam_schedule_id = p_exam_schedule_id;
  END IF;

  PERFORM set_config('examtrack.retention_purge', 'on', true);

  DELETE FROM public.exam_security_events
  WHERE occurred_at < now() - make_interval(days => GREATEST(30, COALESCE(v_days, 180)))
    AND (p_exam_schedule_id IS NULL OR exam_schedule_id = p_exam_schedule_id);

  GET DIAGNOSTICS v_deleted = ROW_COUNT;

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
    'exam_security_retention_purge',
    'exam_security_events',
    p_exam_schedule_id,
    jsonb_build_object('deleted_events', v_deleted, 'retention_days', GREATEST(30, COALESCE(v_days, 180))),
    'Scheduled security log retention cleanup'
  );

  RETURN v_deleted;
END;
$$;

-- ----------------------------------------------------------------------------
-- 8. Function Grants & Execution Isolation
-- ----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.trg_fn_immutable_exam_security_events() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._check_and_bump_rate_limit(text, integer, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._emit_security_alert_internal(uuid, uuid, uuid, text, text, text, text, text, jsonb) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.student_verify_exam_session(uuid, text, text, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.student_verify_question_access(uuid, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.report_auth_security_incident(text, text, text, jsonb) TO anon, authenticated;

GRANT EXECUTE ON FUNCTION public.admin_upsert_exam_security_policy_v2(uuid, integer, integer, boolean, boolean, boolean, boolean, integer, integer, boolean, integer, integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_get_security_intelligence_summary(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_get_security_alerts(text, integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_acknowledge_security_alert(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_save_attempt_ai_risk(uuid, text, integer, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_get_security_monitor_rows_v2(uuid, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_apply_security_retention(uuid) TO authenticated;
