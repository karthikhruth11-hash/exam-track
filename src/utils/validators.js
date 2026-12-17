/**
 * Client-side validation and field normalization helpers for student authentication.
 * Server-side constraints in PostgreSQL also enforce uniqueness and integrity.
 */

const ROLL_NUMBER_REGEX = /^[A-Za-z0-9\-_/]{2,30}$/;
const FULL_NAME_REGEX = /^[A-Za-z\s.'-]{2,100}$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeRollNumber(value) {
  return String(value || '')
    .trim()
    .toUpperCase();
}

export function normalizeFullName(value) {
  return String(value || '')
    .trim()
    .replace(/\s+/g, ' ');
}

export function normalizeEmail(value) {
  return String(value || '')
    .trim()
    .toLowerCase();
}

export function validateRollNumber(value) {
  const clean = normalizeRollNumber(value);
  if (!clean) {
    return 'Student Roll Number is required.';
  }
  if (clean.length < 2 || clean.length > 30) {
    return 'Roll Number must be between 2 and 30 characters.';
  }
  if (!ROLL_NUMBER_REGEX.test(clean)) {
    return 'Roll Number may only contain letters, numbers, hyphens (-), underscores (_), or slashes (/).';
  }
  return '';
}

export function validateFullName(value) {
  const clean = normalizeFullName(value);
  if (!clean) {
    return 'Student Full Name is required.';
  }
  if (clean.length < 2 || clean.length > 100) {
    return 'Full Name must be between 2 and 100 characters.';
  }
  if (!FULL_NAME_REGEX.test(clean)) {
    return 'Full Name may only contain letters, spaces, periods, apostrophes, and hyphens.';
  }
  return '';
}

export function validateEmail(value) {
  const clean = normalizeEmail(value);
  if (!clean) {
    return 'Email Address is required.';
  }
  if (!EMAIL_REGEX.test(clean)) {
    return 'Please enter a valid college or personal email address.';
  }
  return '';
}

export function validatePassword(value) {
  const raw = String(value || '');
  if (!raw) {
    return 'Password is required.';
  }
  if (raw.length < 8) {
    return 'Password must be at least 8 characters long.';
  }
  if (!/[A-Z]/.test(raw) || !/[a-z]/.test(raw) || !/[0-9]/.test(raw)) {
    return 'Password must include at least one uppercase letter, one lowercase letter, and one number.';
  }
  return '';
}

export function validateConfirmPassword(password, confirmPassword) {
  if (!confirmPassword) {
    return 'Please confirm your password.';
  }
  if (password !== confirmPassword) {
    return 'Passwords do not match.';
  }
  return '';
}

export function validateRegistrationForm(values) {
  const errors = {
    rollNumber: validateRollNumber(values.rollNumber),
    fullName: validateFullName(values.fullName),
    email: validateEmail(values.email),
    password: validatePassword(values.password),
    confirmPassword: validateConfirmPassword(values.password, values.confirmPassword),
  };

  const isValid = Object.values(errors).every((msg) => !msg);
  return { isValid, errors };
}

export function validateLoginIdentifier(value, label = 'Email Address or Roll Number') {
  const clean = String(value || '').trim();
  if (!clean) {
    return `${label} is required.`;
  }
  if (clean.includes('@')) {
    return validateEmail(clean);
  }
  if (clean.length < 2 || clean.length > 30 || !ROLL_NUMBER_REGEX.test(clean)) {
    return `Enter a valid Email Address or ${label.toLowerCase()}.`;
  }
  return '';
}

export function validateLoginForm(values, identifierLabel = 'Email Address or Roll Number') {
  const errors = {
    email: validateLoginIdentifier(values.email, identifierLabel),
    password: values.password ? '' : 'Password is required.',
  };

  const isValid = Object.values(errors).every((msg) => !msg);
  return { isValid, errors };
}

export function validateStaffCode(value) {
  const clean = normalizeRollNumber(value);
  if (!clean) {
    return 'Faculty / Staff ID is required.';
  }
  if (clean.length < 2 || clean.length > 30) {
    return 'Faculty / Staff ID must be between 2 and 30 characters.';
  }
  if (!ROLL_NUMBER_REGEX.test(clean)) {
    return 'Faculty / Staff ID may only contain letters, numbers, hyphens (-), underscores (_), or slashes (/).';
  }
  return '';
}

export function validateStaffRegistrationForm(values) {
  const errors = {
    staffCode: validateStaffCode(values.staffCode),
    fullName: validateFullName(values.fullName),
    email: validateEmail(values.email),
    department:
      String(values.department || '').trim().length > 80
        ? 'Department name must be 80 characters or fewer.'
        : '',
    requestedRole: ['teacher', 'admin'].includes(values.requestedRole)
      ? ''
      : 'Please choose a valid requested role.',
    password: validatePassword(values.password),
    confirmPassword: validateConfirmPassword(values.password, values.confirmPassword),
  };

  const isValid = Object.values(errors).every((msg) => !msg);
  return { isValid, errors };
}
