import { Link, NavLink, useNavigate } from 'react-router-dom';
import { APP_CONFIG } from '@/config/appConfig';
import { useAuth } from '@/hooks/useAuth';

/**
 * Responsive top navigation bar adapting to student, staff, or guest sessions.
 */
export function Navbar() {
  const navigate = useNavigate();
  const { isAuthenticated, role, studentProfile, signOut } = useAuth();
  const isStaff = role === 'super_admin' || role === 'admin' || role === 'teacher';

  async function handleSignOut() {
    await signOut();
    navigate(isStaff ? '/admin/login' : '/login', { replace: true });
  }

  return (
    <header>
      <nav
        className="navbar navbar-expand-lg navbar-dark app-navbar py-2"
        aria-label="Primary Navigation"
      >
        <div className="container">
          <Link className="navbar-brand d-flex align-items-center gap-2" to="/">
            <span className="brand-mark" aria-hidden="true">
              <i className="bi bi-mortarboard-fill" />
            </span>
            <span className="d-flex flex-column lh-sm">
              <span className="fs-6 fw-bold">{APP_CONFIG.shortName}</span>
              <span className="text-white-50" style={{ fontSize: '0.7rem', fontWeight: 500 }}>
                College Examination System
              </span>
            </span>
          </Link>

          <button
            className="navbar-toggler border-0"
            type="button"
            data-bs-toggle="collapse"
            data-bs-target="#mainNavbarContent"
            aria-controls="mainNavbarContent"
            aria-expanded="false"
            aria-label="Toggle navigation menu"
          >
            <span className="navbar-toggler-icon" />
          </button>

          <div className="collapse navbar-collapse" id="mainNavbarContent">
            <ul className="navbar-nav ms-auto align-items-lg-center gap-1 gap-lg-2 pt-2 pt-lg-0">
              <li className="nav-item">
                <NavLink
                  to="/"
                  end
                  className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}
                >
                  <i className="bi bi-house-door me-1" aria-hidden="true" />
                  Home
                </NavLink>
              </li>

              {isAuthenticated && isStaff ? (
                <>
                  <li className="nav-item">
                    <NavLink
                      to="/admin"
                      end
                      className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}
                    >
                      <i className="bi bi-speedometer2 me-1" aria-hidden="true" />
                      Admin Dashboard
                    </NavLink>
                  </li>
                  <li className="nav-item">
                    <NavLink
                      to="/admin/students"
                      className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}
                    >
                      <i className="bi bi-people me-1" aria-hidden="true" />
                      Students
                    </NavLink>
                  </li>
                  <li className="nav-item">
                    <NavLink
                      to="/admin/questions"
                      className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}
                    >
                      <i className="bi bi-journal-text me-1" aria-hidden="true" />
                      Papers
                    </NavLink>
                  </li>
                  <li className="nav-item">
                    <NavLink
                      to="/admin/ai-generator"
                      className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}
                    >
                      <i className="bi bi-stars me-1" aria-hidden="true" />
                      AI Generator
                    </NavLink>
                  </li>
                  <li className="nav-item">
                    <NavLink
                      to="/admin/assignments"
                      className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}
                    >
                      <i className="bi bi-person-lines-fill me-1" aria-hidden="true" />
                      Assignments
                    </NavLink>
                  </li>
                  <li className="nav-item">
                    <NavLink
                      to="/admin/examinations"
                      className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}
                    >
                      <i className="bi bi-calendar2-check me-1" aria-hidden="true" />
                      Exams
                    </NavLink>
                  </li>
                  <li className="nav-item">
                    <NavLink
                      to="/admin/results"
                      className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}
                    >
                      <i className="bi bi-clipboard-check me-1" aria-hidden="true" />
                      Results
                    </NavLink>
                  </li>
                  <li className="nav-item">
                    <NavLink
                      to="/admin/analytics"
                      className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}
                    >
                      <i className="bi bi-bar-chart-line me-1" aria-hidden="true" />
                      Analytics
                    </NavLink>
                  </li>
                  <li className="nav-item ms-lg-1">
                    <button
                      type="button"
                      className="btn btn-outline-light btn-sm fw-semibold px-3"
                      onClick={handleSignOut}
                    >
                      <i className="bi bi-box-arrow-right me-1" aria-hidden="true" />
                      Sign Out
                    </button>
                  </li>
                </>
              ) : isAuthenticated && role === 'student' ? (
                <>
                  <li className="nav-item">
                    <NavLink
                      to="/student"
                      end
                      className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}
                    >
                      <i className="bi bi-person-badge me-1" aria-hidden="true" />
                      Student Portal
                    </NavLink>
                  </li>
                  <li className="nav-item">
                    <NavLink
                      to="/student/analytics"
                      className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}
                    >
                      <i className="bi bi-trophy me-1" aria-hidden="true" />
                      Leaderboard &amp; Charts
                    </NavLink>
                  </li>
                  {studentProfile?.roll_number ? (
                    <li className="nav-item ms-lg-1">
                      <span className="badge rounded-pill text-bg-light text-primary-emphasis px-3 py-2 fw-semibold">
                        Roll: {studentProfile.roll_number}
                      </span>
                    </li>
                  ) : null}
                  <li className="nav-item ms-lg-1">
                    <button
                      type="button"
                      className="btn btn-outline-light btn-sm fw-semibold px-3"
                      onClick={handleSignOut}
                    >
                      <i className="bi bi-box-arrow-right me-1" aria-hidden="true" />
                      Sign Out
                    </button>
                  </li>
                </>
              ) : isAuthenticated ? (
                <li className="nav-item ms-lg-1">
                  <button
                    type="button"
                    className="btn btn-outline-light btn-sm fw-semibold px-3"
                    onClick={handleSignOut}
                  >
                    <i className="bi bi-box-arrow-right me-1" aria-hidden="true" />
                    Sign Out
                  </button>
                </li>
              ) : (
                <>
                  <li className="nav-item">
                    <NavLink
                      to="/login"
                      className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}
                    >
                      <i className="bi bi-box-arrow-in-right me-1" aria-hidden="true" />
                      Student Login
                    </NavLink>
                  </li>
                  <li className="nav-item">
                    <NavLink
                      to="/admin/login"
                      className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}
                    >
                      <i className="bi bi-shield-lock me-1" aria-hidden="true" />
                      Admin Login
                    </NavLink>
                  </li>
                  <li className="nav-item ms-lg-1">
                    <Link to="/register" className="btn btn-light btn-sm fw-semibold px-3">
                      <i className="bi bi-person-plus me-1" aria-hidden="true" />
                      Student Register
                    </Link>
                  </li>
                </>
              )}
            </ul>
          </div>
        </div>
      </nav>
    </header>
  );
}

