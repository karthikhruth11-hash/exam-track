import { useEffect, useId, useRef } from 'react';

const TURNSTILE_SCRIPT_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

function ensureTurnstileScriptLoaded() {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.resolve(null);
  }
  if (window.turnstile) {
    return Promise.resolve(window.turnstile);
  }
  const existing = document.querySelector(`script[src="${TURNSTILE_SCRIPT_SRC}"]`);
  if (existing) {
    return new Promise((resolve) => {
      existing.addEventListener('load', () => resolve(window.turnstile || null), { once: true });
      existing.addEventListener('error', () => resolve(null), { once: true });
    });
  }

  return new Promise((resolve) => {
    const script = document.createElement('script');
    script.src = TURNSTILE_SCRIPT_SRC;
    script.async = true;
    script.defer = true;
    script.onload = () => resolve(window.turnstile || null);
    script.onerror = () => resolve(null);
    document.head.appendChild(script);
  });
}

/**
 * Provides automated bot protection via a hidden honeypot field and, when VITE_TURNSTILE_SITE_KEY
 * is configured, renders Cloudflare Turnstile natively for Supabase Auth CAPTCHA verification.
 */
export function BotProtectionField({
  honeypotValue = '',
  onHoneypotChange,
  onCaptchaTokenChange,
  resetSignal = 0,
}) {
  const siteKey = String(import.meta.env.VITE_TURNSTILE_SITE_KEY || '').trim();
  const widgetRef = useRef(null);
  const widgetIdRef = useRef(null);
  const honeypotId = useId();

  useEffect(() => {
    if (!siteKey || !widgetRef.current) {
      return undefined;
    }

    let cancelled = false;
    ensureTurnstileScriptLoaded().then((turnstile) => {
      if (cancelled || !turnstile || !widgetRef.current) {
        return;
      }
      if (widgetIdRef.current !== null) {
        try {
          turnstile.remove(widgetIdRef.current);
        } catch {
          // Ignore stale widget cleanup
        }
      }
      widgetIdRef.current = turnstile.render(widgetRef.current, {
        sitekey: siteKey,
        theme: 'light',
        callback: (token) => onCaptchaTokenChange?.(token || ''),
        'expired-callback': () => onCaptchaTokenChange?.(''),
        'error-callback': () => onCaptchaTokenChange?.(''),
      });
    });

    return () => {
      cancelled = true;
      if (widgetIdRef.current !== null && window.turnstile) {
        try {
          window.turnstile.remove(widgetIdRef.current);
        } catch {
          // Ignore unmount cleanup error
        }
        widgetIdRef.current = null;
      }
    };
  }, [siteKey, onCaptchaTokenChange]);

  useEffect(() => {
    if (!siteKey || widgetIdRef.current === null || !window.turnstile) {
      return;
    }
    try {
      window.turnstile.reset(widgetIdRef.current);
      onCaptchaTokenChange?.('');
    } catch {
      // Ignore reset errors
    }
  }, [resetSignal, siteKey, onCaptchaTokenChange]);

  return (
    <>
      {/* Hidden anti-bot honeypot: stays invisible to human users and stops automated form scripts */}
      <div
        aria-hidden="true"
        style={{
          position: 'absolute',
          left: '-9999px',
          width: '1px',
          height: '1px',
          overflow: 'hidden',
        }}
      >
        <label htmlFor={honeypotId}>Leave this field blank</label>
        <input
          id={honeypotId}
          name="companyWebsite"
          type="text"
          tabIndex={-1}
          autoComplete="off"
          value={honeypotValue}
          onChange={(e) => onHoneypotChange?.(e.target.value)}
        />
      </div>

      {siteKey ? (
        <div className="mt-3">
          <div ref={widgetRef} />
        </div>
      ) : null}
    </>
  );
}
