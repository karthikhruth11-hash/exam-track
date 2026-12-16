import { NavLink } from 'react-router-dom';
import { StatusBadge } from '@/components/common/StatusBadge';
import { useAuth } from '@/hooks/useAuth';

const ACTIVE_ADMIN_LINKS = [
  { to: '/admin', label: 'Overview', icon: 'bi-speedometer2', end: true },
  { to: '/admin/students', label: 'Student Management', icon: 'bi-people', end: false },
  { to: '/admin/questions', label: 'Question Papers', icon: 'bi-journal-text', end: false },
  { to: '/admin/ai-generator', label: 'AI Quiz Generator', icon: 'bi-stars', end: false },
  { to: '/admin/assignments', label: 'Assignments', icon: 'bi-person-lines-fill', end: false },
  { to: '/admin/examinations', label: 'Examinations', icon: 'bi-calendar2-check', end: false },
  { to: '/admin/security', label: 'Exam Security', icon: 'bi-shield-lock', end: false },
  { to: '/admin/results', label: 'Result Management', icon: 'bi-clipboard-check', end: false },
  { to: '/admin/analytics', label: 'Leaderboard & Analytics', icon: 'bi-bar-chart-line', end: false },
];

/**
 * Responsive administrative workspace shell with persistent sidebar navigation.
 */
export function AdminLayout({ children }) {
  const { user, role } = useAuth();
  const displayRole = role === 'teacher' ? 'Teacher' : 'Admin';

  return (
    <div className="row g-4 align-items-start">
      <aside className="col-12 col-lg-3" aria-label="Admin Navigation">
        <div className="admin-sidebar p-3">
          <div className="d-flex align-items-center justify-content-between pb-3 mb-3 border-bottom">
            <div>
              <div className="fw-bold text-dark small text-uppercase">Administration</div>
              <div className="text-muted text-truncate" style={{ fontSize: '0.78rem', maxWidth: '11rem' }}>
                {user?.email || 'Staff Account'}
              </div>
            </div>
            <StatusBadge label={displayRole} variant="info" icon="bi-shield-check" />
          </div>

          <nav className="d-flex flex-column gap-1">
            {ACTIVE_ADMIN_LINKS.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                className={({ isActive }) => `admin-nav-link ${isActive ? 'active' : ''}`}
              >
                <span>
                  <i className={`bi ${item.icon} me-2`} aria-hidden="true" />
                  {item.label}
                </span>
                <i className="bi bi-chevron-right small opacity-50" aria-hidden="true" />
              </NavLink>
            ))}

            {role === 'super_admin' || role === 'admin' ? (
              <NavLink
                to="/admin/users"
                className={({ isActive }) => `admin-nav-link ${isActive ? 'active' : ''}`}
              >
                <span>
                  <i className="bi bi-person-gear me-2" aria-hidden="true" />
                  User Management
                </span>
                <i className="bi bi-chevron-right small opacity-50" aria-hidden="true" />
              </NavLink>
            ) : null}

            {role === 'super_admin' ? (
              <NavLink
                to="/admin/access"
                className={({ isActive }) => `admin-nav-link ${isActive ? 'active' : ''}`}
              >
                <span>
                  <i className="bi bi-key me-2" aria-hidden="true" />
                  Admin Access
                </span>
                <i className="bi bi-chevron-right small opacity-50" aria-hidden="true" />
              </NavLink>
            ) : null}
          </nav>
        </div>
      </aside>

      <div className="col-12 col-lg-9">{children}</div>
    </div>
  );
}
