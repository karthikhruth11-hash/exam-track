import {
  RATE_LIMIT_ERROR_MESSAGE,
  startAuthCooldown,
} from './authRateLimiter.js';

export const REGISTRATION_NETWORK_ERROR =
  'Unable to complete registration. Please check your connection and try again.';

export function buildRedirectUrl(
  routePath = '/login',
  {
    origin = typeof window !== 'undefined' ? window.location.origin : '',
    basePath = typeof import.meta !== 'undefined' && import.meta.env
      ? import.meta.env.BASE_URL || '/'
      : '/',
  } = {},
) {
  if (!origin) {
    return undefined;
  }
  const cleanBase = String(basePath || '/').replace(/\/+$/, '');
  const normalizedRoute = String(routePath || '/').startsWith('/')
    ? routePath
    : `/${routePath}`;
  return `${origin}${cleanBase}${normalizedRoute}`;
}

export function assertHumanSubmission({ honeypot = '', captchaToken = '', turnstileSiteKey = '' } = {}) {
  if (String(honeypot || '').trim() !== '') {
    throw new Error('Automated submission detected and blocked.');
  }
  const siteKey = String(turnstileSiteKey || '').trim();
  if (siteKey && !String(captchaToken || '').trim()) {
    throw new Error('Please complete the CAPTCHA verification check before submitting.');
  }
}

export function isNetworkFailure(error, combinedMessage = '') {
  const text = combinedMessage || `${error?.code || ''} ${error?.message || ''}`;
  return (
    (typeof navigator !== 'undefined' && navigator.onLine === false) ||
    error?.name === 'AbortError' ||
    (error?.name === 'TypeError' && /fetch|network/i.test(text)) ||
    /failed to fetch|networkerror|network request failed|fetch failed|load failed|err_internet_disconnected|timed out/i.test(
      text,
    )
  );
}

/**
 * Formats Supabase signup, resend, and recovery errors cleanly without duplicating handling logic.
 */
export function buildFormattedAuthError(
  error,
  {
    fallbackMessage = 'Registration failed. Please verify your details.',
    networkMessage = REGISTRATION_NETWORK_ERROR,
    checkRollNumber = false,
    cooldownScope = 'student_signup',
  } = {},
) {
  const message = error?.message || fallbackMessage;
  const code = error?.code || '';
  const combined = `${code} ${message}`;

  if (isNetworkFailure(error, combined)) {
    return new Error(networkMessage);
  }

  if (
    error?.status === 429 ||
    /rate limit|over_email_send_rate_limit|over_request_rate_limit|too many requests|429/i.test(
      combined,
    )
  ) {
    const retrySeconds = startAuthCooldown(cooldownScope, 60);
    const err = new Error(RATE_LIMIT_ERROR_MESSAGE);
    err.isRateLimit = true;
    err.retryAfterSeconds = retrySeconds;
    return err;
  }

  if (checkRollNumber && /roll_number|uq_students_roll_number_ci|student roll number/i.test(combined)) {
    const err = new Error('This Student Roll Number is already registered.');
    err.fieldErrors = { rollNumber: 'This Student Roll Number is already registered.' };
    return err;
  }

  if (/staff_code|faculty\s*\/\s*staff id/i.test(combined)) {
    const err = new Error('This Faculty / Staff ID is already registered.');
    err.fieldErrors = { staffCode: 'This Faculty / Staff ID is already registered.' };
    return err;
  }

  if (/already registered|already exists|email_exists|user_already_exists/i.test(combined)) {
    const err = new Error('An account with this email address already exists.');
    err.fieldErrors = { email: 'This Email Address is already registered.' };
    return err;
  }

  return new Error(message);
}
