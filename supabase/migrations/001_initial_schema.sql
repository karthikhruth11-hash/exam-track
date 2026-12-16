-- ============================================================================
-- Phase 2 Migration 001: Core Examination System PostgreSQL Schema
-- Student Progress Tracking and Online Examination Management System
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Shared trigger helper to keep updated_at accurate on every row modification
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

-- Normalize student identifiers before save so roll numbers and emails stay canonical
CREATE OR REPLACE FUNCTION public.normalize_student_fields()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.roll_number = upper(trim(NEW.roll_number));
  NEW.full_name = trim(regexp_replace(NEW.full_name, '\s+', ' ', 'g'));
  NEW.email = lower(trim(NEW.email));
  RETURN NEW;
END;
$$;

-- ----------------------------------------------------------------------------
-- 1. user_roles: Authoritative RBAC role mapping (student / teacher / admin)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.user_roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE,
  role text NOT NULL DEFAULT 'student'
    CHECK (role IN ('student', 'teacher', 'admin')),
  assigned_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_user_roles_role ON public.user_roles (role);

CREATE TRIGGER trg_user_roles_updated_at
  BEFORE UPDATE ON public.user_roles
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 2. students: Registered college student profiles and verification status
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.students (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE,
  roll_number text NOT NULL CHECK (char_length(trim(roll_number)) >= 2),
  full_name text NOT NULL CHECK (char_length(trim(full_name)) >= 2),
  email text NOT NULL CHECK (position('@' in email) > 1),
  status text NOT NULL DEFAULT 'pending_approval'
    CHECK (status IN ('pending_approval', 'approved', 'rejected', 'suspended')),
  status_reason text,
  verified_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_students_roll_number_ci
  ON public.students (upper(trim(roll_number)));

CREATE UNIQUE INDEX IF NOT EXISTS uq_students_email_ci
  ON public.students (lower(trim(email)));

CREATE INDEX IF NOT EXISTS idx_students_status ON public.students (status);
CREATE INDEX IF NOT EXISTS idx_students_created_at ON public.students (created_at DESC);

CREATE TRIGGER trg_students_normalize
  BEFORE INSERT OR UPDATE ON public.students
  FOR EACH ROW
  EXECUTE FUNCTION public.normalize_student_fields();

CREATE TRIGGER trg_students_updated_at
  BEFORE UPDATE ON public.students
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 3. quiz_sets: Question paper sets (initialized with Set A, Set B, Set C)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.quiz_sets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE CHECK (char_length(trim(code)) > 0),
  title text NOT NULL UNIQUE CHECK (char_length(trim(title)) > 0),
  description text,
  total_questions integer NOT NULL DEFAULT 20 CHECK (total_questions > 0),
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_quiz_sets_active ON public.quiz_sets (is_active);

CREATE TRIGGER trg_quiz_sets_updated_at
  BEFORE UPDATE ON public.quiz_sets
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 4. questions: Multiple-choice questions belonging to a quiz set
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.questions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  quiz_set_id uuid NOT NULL REFERENCES public.quiz_sets(id) ON DELETE CASCADE,
  question_number integer CHECK (question_number IS NULL OR question_number > 0),
  question_text text NOT NULL CHECK (char_length(trim(question_text)) > 0),
  option_a text NOT NULL CHECK (char_length(trim(option_a)) > 0),
  option_b text NOT NULL CHECK (char_length(trim(option_b)) > 0),
  option_c text NOT NULL CHECK (char_length(trim(option_c)) > 0),
  option_d text NOT NULL CHECK (char_length(trim(option_d)) > 0),
  correct_option text NOT NULL CHECK (correct_option IN ('A', 'B', 'C', 'D')),
  explanation text,
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_questions_quiz_set_id ON public.questions (quiz_set_id);
CREATE INDEX IF NOT EXISTS idx_questions_active ON public.questions (quiz_set_id, is_active);

CREATE TRIGGER trg_questions_updated_at
  BEFORE UPDATE ON public.questions
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 5. exam_schedules: Scheduled college examinations and authoritative windows
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.exam_schedules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL CHECK (char_length(trim(title)) > 0),
  description text,
  default_quiz_set_id uuid REFERENCES public.quiz_sets(id) ON DELETE RESTRICT,
  exam_date date NOT NULL,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  duration_minutes integer NOT NULL CHECK (duration_minutes > 0),
  total_questions integer NOT NULL DEFAULT 20 CHECK (total_questions > 0),
  total_marks numeric(6, 2) NOT NULL DEFAULT 20 CHECK (total_marks > 0),
  is_available boolean NOT NULL DEFAULT false,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_exam_schedule_window CHECK (ends_at > starts_at)
);

CREATE INDEX IF NOT EXISTS idx_exam_schedules_date ON public.exam_schedules (exam_date DESC);
CREATE INDEX IF NOT EXISTS idx_exam_schedules_window
  ON public.exam_schedules (is_available, starts_at, ends_at);

CREATE TRIGGER trg_exam_schedules_updated_at
  BEFORE UPDATE ON public.exam_schedules
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 6. student_assignments: Individual student-to-question-paper assignment
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.student_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_schedule_id uuid NOT NULL REFERENCES public.exam_schedules(id) ON DELETE CASCADE,
  student_id uuid NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  quiz_set_id uuid NOT NULL REFERENCES public.quiz_sets(id) ON DELETE RESTRICT,
  assigned_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  is_locked boolean NOT NULL DEFAULT false,
  reassignment_reason text,
  max_attempts integer NOT NULL DEFAULT 1 CHECK (max_attempts >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_assignment_schedule_student UNIQUE (exam_schedule_id, student_id)
);

CREATE INDEX IF NOT EXISTS idx_assignments_student ON public.student_assignments (student_id);
CREATE INDEX IF NOT EXISTS idx_assignments_quiz_set ON public.student_assignments (quiz_set_id);

CREATE TRIGGER trg_student_assignments_updated_at
  BEFORE UPDATE ON public.student_assignments
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 7. quiz_attempts: Server-randomized attempt state and authoritative deadline
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.quiz_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  assignment_id uuid NOT NULL REFERENCES public.student_assignments(id) ON DELETE CASCADE,
  exam_schedule_id uuid NOT NULL REFERENCES public.exam_schedules(id) ON DELETE CASCADE,
  student_id uuid NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  quiz_set_id uuid NOT NULL REFERENCES public.quiz_sets(id) ON DELETE RESTRICT,
  attempt_number integer NOT NULL DEFAULT 1 CHECK (attempt_number >= 1),
  status text NOT NULL DEFAULT 'in_progress'
    CHECK (status IN ('in_progress', 'submitted', 'auto_submitted', 'expired')),
  question_order jsonb NOT NULL DEFAULT '[]'::jsonb,
  started_at timestamptz NOT NULL DEFAULT now(),
  deadline_at timestamptz NOT NULL,
  submitted_at timestamptz,
  last_saved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_attempt_assignment_number UNIQUE (assignment_id, attempt_number)
);

CREATE INDEX IF NOT EXISTS idx_quiz_attempts_student ON public.quiz_attempts (student_id);
CREATE INDEX IF NOT EXISTS idx_quiz_attempts_schedule_status
  ON public.quiz_attempts (exam_schedule_id, status);

CREATE TRIGGER trg_quiz_attempts_updated_at
  BEFORE UPDATE ON public.quiz_attempts
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 8. student_answers: Saved answers per attempt and question
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.student_answers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  attempt_id uuid NOT NULL REFERENCES public.quiz_attempts(id) ON DELETE CASCADE,
  question_id uuid NOT NULL REFERENCES public.questions(id) ON DELETE RESTRICT,
  selected_option text CHECK (selected_option IS NULL OR selected_option IN ('A', 'B', 'C', 'D')),
  is_marked_for_review boolean NOT NULL DEFAULT false,
  answered_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_answer_attempt_question UNIQUE (attempt_id, question_id)
);

CREATE INDEX IF NOT EXISTS idx_student_answers_attempt ON public.student_answers (attempt_id);

CREATE TRIGGER trg_student_answers_updated_at
  BEFORE UPDATE ON public.student_answers
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 9. exam_results: Backend-evaluated marks and publication lifecycle state
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.exam_results (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  attempt_id uuid NOT NULL UNIQUE REFERENCES public.quiz_attempts(id) ON DELETE CASCADE,
  assignment_id uuid NOT NULL REFERENCES public.student_assignments(id) ON DELETE CASCADE,
  exam_schedule_id uuid NOT NULL REFERENCES public.exam_schedules(id) ON DELETE CASCADE,
  student_id uuid NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  quiz_set_id uuid NOT NULL REFERENCES public.quiz_sets(id) ON DELETE RESTRICT,
  total_questions integer NOT NULL CHECK (total_questions > 0),
  correct_count integer NOT NULL DEFAULT 0 CHECK (correct_count >= 0),
  incorrect_count integer NOT NULL DEFAULT 0 CHECK (incorrect_count >= 0),
  unanswered_count integer NOT NULL DEFAULT 0 CHECK (unanswered_count >= 0),
  marks_obtained numeric(6, 2) NOT NULL DEFAULT 0 CHECK (marks_obtained >= 0),
  total_marks numeric(6, 2) NOT NULL DEFAULT 20 CHECK (total_marks > 0),
  percentage numeric(5, 2) NOT NULL DEFAULT 0 CHECK (percentage >= 0 AND percentage <= 100),
  result_status text NOT NULL DEFAULT 'awaiting_verification'
    CHECK (
      result_status IN (
        'not_submitted',
        'submitted',
        'awaiting_verification',
        'approved',
        'published'
      )
    ),
  submitted_at timestamptz NOT NULL,
  evaluated_at timestamptz NOT NULL DEFAULT now(),
  verified_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  verified_at timestamptz,
  published_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  published_at timestamptz,
  correction_notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_exam_results_student ON public.exam_results (student_id);
CREATE INDEX IF NOT EXISTS idx_exam_results_status ON public.exam_results (result_status);
CREATE INDEX IF NOT EXISTS idx_exam_results_leaderboard
  ON public.exam_results (exam_schedule_id, quiz_set_id, result_status, marks_obtained DESC, submitted_at ASC);

CREATE TRIGGER trg_exam_results_updated_at
  BEFORE UPDATE ON public.exam_results
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 10. result_publications: Approval, publication, and correction trail
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.result_publications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_result_id uuid NOT NULL REFERENCES public.exam_results(id) ON DELETE CASCADE,
  exam_schedule_id uuid NOT NULL REFERENCES public.exam_schedules(id) ON DELETE CASCADE,
  action text NOT NULL CHECK (action IN ('approved', 'published', 'unpublished', 'corrected')),
  previous_status text,
  new_status text NOT NULL,
  previous_marks numeric(6, 2),
  new_marks numeric(6, 2),
  notes text,
  acted_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  acted_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_result_publications_result
  ON public.result_publications (exam_result_id, acted_at DESC);

-- ----------------------------------------------------------------------------
-- 11. audit_logs: Immutable administrative audit trail for sensitive actions
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  actor_role text,
  action text NOT NULL,
  target_table text NOT NULL,
  target_id uuid,
  old_values jsonb,
  new_values jsonb,
  reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_target ON public.audit_logs (target_table, target_id);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON public.audit_logs (created_at DESC);
