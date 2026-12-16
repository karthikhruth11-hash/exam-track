import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { APP_CONFIG } from '@/config/appConfig';
import { useAuth } from '@/hooks/useAuth';
import { getSupabaseConfigStatus } from '@/lib/supabaseClient';
import { checkDatabaseConnection } from '@/services/systemService';

/**
 * Clean, executive institutional landing page focused strictly on direct portal access.
 */
export function HomePage() {
  const supabaseStatus = getSupabaseConfigStatus();
  const { isAuthenticated, role, studentProfile } = useAuth();
  const isStaff = role === 'super_admin' || role === 'admin' || role === 'teacher';
  const [portalOnline, setPortalOnline] = useState(supabaseStatus.isConfigured);

  useEffect(() => {
    if (!supabaseStatus.isConfigured) {
      return undefined;
    }

    let cancelled = false;
    checkDatabaseConnection()
      .then((result) => {
        if (!cancelled) {
          setPortalOnline(Boolean(result?.connected));
        }
      })
      .catch(() => {
        if (!cancelled) {
          setPortalOnline(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [supabaseStatus.isConfigured]);

  const portalCards = isAuthenticated && isStaff
    ? [
        {
          to: '/admin',
          icon: 'bi-speedometer2',
          tone: 'icon-tile-primary',
          title: 'Admin Overview',
          subtitle: 'View live student counts, pending approvals, and assessment metrics.',
          cta: 'Open Overview',
        },
        {
          to: '/admin/examinations',
          icon: 'bi-calendar2-check',
          tone: 'icon-tile-emerald',
          title: 'Examinations & Question Sets',
          subtitle: 'Schedule exam windows, assign Set A/B/C papers, and track submissions.',
          cta: 'Manage Exams',
        },
        {
          to: '/admin/security',
          icon: 'bi-shield-lock',
          tone: 'icon-tile-slate',
          title: 'Security & Result Moderation',
          subtitle: 'Monitor active session integrity, inspect violations, and publish results.',
          cta: 'Security Center',
        },
      ]
    : isAuthenticated && role === 'student'
      ? [
          {
            to: '/student',
            icon: 'bi-journal-text',
            tone: 'icon-tile-primary',
            title: 'My Assigned Examinations',
            subtitle: 'Check your active assessment window and launch your examination.',
            cta: 'Open Exam Portal',
          },
          {
            to: '/student',
            icon: 'bi-clipboard-check',
            tone: 'icon-tile-emerald',
            title: 'Published Results & Review',
            subtitle: 'Inspect instructor-verified scores and review explanations after publication.',
            cta: 'View Results',
          },
          {
            to: '/student/analytics',
            icon: 'bi-bar-chart-line',
            tone: 'icon-tile-slate',
            title: 'Analytics & Leaderboard',
            subtitle: 'Track performance trends, set-wise accuracy, and class rankings.',
            cta: 'View Analytics',
          },
        ]
      : [
          {
            to: '/register',
            icon: 'bi-person-plus',
            tone: 'icon-tile-primary',
            title: 'Student Registration',
            subtitle: 'Enroll using your college roll number and academic email address.',
            cta: 'Register Now',
          },
          {
            to: '/login',
            icon: 'bi-box-arrow-in-right',
            tone: 'icon-tile-emerald',
            title: 'Student Portal Login',
            subtitle: 'Sign in to access assigned examinations and published score reports.',
            cta: 'Student Sign In',
          },
          {
            to: '/admin/login',
            icon: 'bi-shield-lock',
            tone: 'icon-tile-slate',
            title: 'Faculty & Admin Login',
            subtitle: 'Authorized portal for verification, scheduling, monitoring, and grading.',
            cta: 'Staff Sign In',
          },
        ];

  return (
    <div className="d-flex flex-column gap-4 py-2">
      {/* Focused Institutional Hero */}
      <section className="hero-surface p-4 p-lg-5">
        <div className="hero-content d-flex flex-column gap-3">
          <div className="d-flex flex-wrap align-items-center justify-content-between gap-2">
            <span className="d-inline-flex align-items-center gap-2 px-3 py-1 rounded-pill bg-white bg-opacity-10 border border-white border-opacity-25 small fw-semibold">
              <i className="bi bi-mortarboard-fill" aria-hidden="true" />
              <span>{APP_CONFIG.shortName} &middot; Academic Assessment Portal</span>
            </span>

            <span className="d-inline-flex align-items-center gap-2 px-3 py-1 rounded-pill bg-white bg-opacity-10 border border-white border-opacity-25 small">
              <span
                className={`rounded-circle d-inline-block ${
                  portalOnline ? 'bg-success' : 'bg-warning'
                }`}
                style={{ width: '8px', height: '8px' }}
                aria-hidden="true"
              />
              <span>
                {isAuthenticated && role === 'student' && studentProfile?.roll_number
                  ? `Roll No: ${studentProfile.roll_number}`
                  : isAuthenticated && isStaff
                    ? 'Staff Session Active'
                    : portalOnline
                      ? 'System Online'
                      : 'Connecting'}
              </span>
            </span>
          </div>

          <div>
            <h1 className="display-6 fw-bold mb-2">{APP_CONFIG.fullName}</h1>
            <p className="lead text-white text-opacity-75 mb-0" style={{ maxWidth: '46rem' }}>
              {isAuthenticated && isStaff
                ? 'Manage student verifications, examination schedules, real-time integrity monitoring, and verified result publication.'
                : isAuthenticated && role === 'student'
                  ? 'Access your scheduled online examinations, view instructor-published results, and track your academic progress.'
                  : 'Verified college examination portal for secure timed assessments, curated question sets, and structured performance tracking.'}
            </p>
          </div>

          <div className="d-flex flex-wrap gap-2 pt-1">
            {isAuthenticated && isStaff ? (
              <>
                <Link to="/admin" className="btn btn-light fw-semibold px-4 py-2">
                  <i className="bi bi-speedometer2 me-2" aria-hidden="true" />
                  Open Admin Dashboard
                </Link>
                <Link to="/admin/examinations" className="btn btn-outline-light fw-semibold px-4 py-2">
                  Examinations
                </Link>
              </>
            ) : isAuthenticated && role === 'student' ? (
              <>
                <Link to="/student" className="btn btn-light fw-semibold px-4 py-2">
                  <i className="bi bi-person-badge me-2" aria-hidden="true" />
                  Go to Student Portal
                </Link>
                <Link to="/student/analytics" className="btn btn-outline-light fw-semibold px-4 py-2">
                  Results &amp; Analytics
                </Link>
              </>
            ) : (
              <>
                <Link to="/login" className="btn btn-light fw-semibold px-4 py-2">
                  <i className="bi bi-box-arrow-in-right me-2" aria-hidden="true" />
                  Student Login
                </Link>
                <Link to="/register" className="btn btn-outline-light fw-semibold px-4 py-2">
                  Register Account
                </Link>
              </>
            )}
          </div>
        </div>
      </section>

      {/* Crisp Direct-Access Portal Cards */}
      <section aria-label="Portal Quick Access">
        <div className="row g-3 g-md-4">
          {portalCards.map((card) => (
            <div className="col-12 col-md-4" key={card.title}>
              <Link to={card.to} className="text-decoration-none d-block h-100">
                <article className="surface-card surface-card-hover p-4 h-100 d-flex flex-column justify-content-between">
                  <div>
                    <div className={`icon-tile ${card.tone} mb-3`}>
                      <i className={`bi ${card.icon}`} aria-hidden="true" />
                    </div>
                    <h2 className="h5 fw-bold text-dark mb-2">{card.title}</h2>
                    <p className="text-secondary small mb-3">{card.subtitle}</p>
                  </div>
                  <div className="text-primary fw-semibold small d-flex align-items-center gap-1 pt-2 border-top">
                    <span>{card.cta}</span>
                    <i className="bi bi-arrow-right" aria-hidden="true" />
                  </div>
                </article>
              </Link>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
