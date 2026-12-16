-- ============================================================================
-- Migration 017: Automatic Student Account Approval on Registration
-- Removes manual administrator approval blocking for student logins/exams
-- while keeping Super Admin approval mandatory for faculty/admin registrations
-- and preserving admin suspend/reject moderation controls.
-- ============================================================================

-- 1. Set default status on public.students to 'approved'
ALTER TABLE public.students
  ALTER COLUMN status SET DEFAULT 'approved';

-- 1b. Confirm any previously registered unconfirmed accounts so no existing student is blocked
UPDATE auth.users
SET email_confirmed_at = COALESCE(email_confirmed_at, now())
WHERE email_confirmed_at IS NULL;

-- 2. Approve all existing student accounts currently in 'pending_approval'
UPDATE public.students
SET
  status = 'approved',
  status_reason = COALESCE(status_reason, 'Auto-approved (direct student login enabled)'),
  verified_at = COALESCE(verified_at, now())
WHERE status = 'pending_approval';

-- 3. Update auth signup trigger so student accounts start as 'approved' immediately,
--    while faculty/admin registrations strictly remain 'pending_staff' / 'pending_approval'.
CREATE OR REPLACE FUNCTION public.handle_new_auth_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_account_type text := lower(trim(COALESCE(NEW.raw_user_meta_data ->> 'account_type', '')));
  v_roll_number text := upper(trim(COALESCE(NEW.raw_user_meta_data ->> 'roll_number', '')));
  v_staff_code text := upper(trim(COALESCE(NEW.raw_user_meta_data ->> 'staff_code', '')));
  v_full_name text := trim(regexp_replace(COALESCE(NEW.raw_user_meta_data ->> 'full_name', ''), '\s+', ' ', 'g'));
  v_department text := NULLIF(trim(COALESCE(NEW.raw_user_meta_data ->> 'department', '')), '');
  v_requested_role text := lower(trim(COALESCE(NEW.raw_user_meta_data ->> 'requested_role', 'teacher')));
  v_clean_email text := lower(trim(NEW.email));
BEGIN
  IF v_account_type = 'staff' OR v_staff_code <> '' THEN
    IF v_staff_code = '' OR v_full_name = '' THEN
      RAISE EXCEPTION 'Faculty/Staff ID and Full Name are required for staff registration.';
    END IF;

    IF v_requested_role NOT IN ('teacher', 'admin') THEN
      v_requested_role := 'teacher';
    END IF;

    IF EXISTS (SELECT 1 FROM public.students WHERE lower(trim(email)) = v_clean_email) THEN
      RAISE EXCEPTION 'This email address is already registered as a student.';
    END IF;

    -- Staff/admin accounts ALWAYS require Super Admin approval
    INSERT INTO public.user_roles (user_id, role)
    VALUES (NEW.id, 'pending_staff')
    ON CONFLICT (user_id) DO NOTHING;

    INSERT INTO public.staff_profiles (
      user_id,
      staff_code,
      full_name,
      email,
      department,
      requested_role,
      status
    )
    VALUES (
      NEW.id,
      v_staff_code,
      v_full_name,
      v_clean_email,
      v_department,
      v_requested_role,
      'pending_approval'
    );

  ELSIF v_roll_number <> '' THEN
    IF v_full_name = '' THEN
      RAISE EXCEPTION 'Student full name is required for registration.';
    END IF;

    IF EXISTS (SELECT 1 FROM public.staff_profiles WHERE lower(trim(email)) = v_clean_email) THEN
      RAISE EXCEPTION 'This email address is already registered as faculty/staff.';
    END IF;

    INSERT INTO public.user_roles (user_id, role)
    VALUES (NEW.id, 'student')
    ON CONFLICT (user_id) DO NOTHING;

    -- Student accounts are automatically approved for immediate login & exam access
    INSERT INTO public.students (user_id, roll_number, full_name, email, status, verified_at)
    VALUES (NEW.id, v_roll_number, v_full_name, v_clean_email, 'approved', now());
  END IF;

  RETURN NEW;
END;
$$;
