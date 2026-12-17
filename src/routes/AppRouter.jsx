import { Route, Routes } from 'react-router-dom';
import { ProtectedRoute } from '@/components/auth/ProtectedRoute';
import { MainLayout } from '@/components/layout/MainLayout';
import { HomePage } from '@/pages/HomePage';
import { NotFoundPage } from '@/pages/NotFoundPage';
import { SystemStatusPage } from '@/pages/SystemStatusPage';
import { AdminAccessPage } from '@/pages/admin/AdminAccessPage';
import { AdminAiGeneratorPage } from '@/pages/admin/AdminAiGeneratorPage';
import { AdminAnalyticsPage } from '@/pages/admin/AdminAnalyticsPage';
import { AdminAssignmentsPage } from '@/pages/admin/AdminAssignmentsPage';
import { AdminExaminationsPage } from '@/pages/admin/AdminExaminationsPage';
import { AdminLoginPage } from '@/pages/admin/AdminLoginPage';
import { AdminOverviewPage } from '@/pages/admin/AdminOverviewPage';
import { AdminQuestionsPage } from '@/pages/admin/AdminQuestionsPage';
import { AdminRegisterPage } from '@/pages/admin/AdminRegisterPage';
import { AdminResultsPage } from '@/pages/admin/AdminResultsPage';
import { AdminSecurityPage } from '@/pages/admin/AdminSecurityPage';
import { AdminStudentsPage } from '@/pages/admin/AdminStudentsPage';
import { AdminUsersPage } from '@/pages/admin/AdminUsersPage';
import { ForgotPasswordPage } from '@/pages/auth/ForgotPasswordPage';
import { LoginPage } from '@/pages/auth/LoginPage';
import { RegisterPage } from '@/pages/auth/RegisterPage';
import { ResetPasswordPage } from '@/pages/auth/ResetPasswordPage';
import { StudentAnalyticsPage } from '@/pages/student/StudentAnalyticsPage';
import { StudentDashboardPage } from '@/pages/student/StudentDashboardPage';
import { StudentExamPage } from '@/pages/student/StudentExamPage';

/**
 * Central application router separating public, student, distraction-free exam, and admin routes.
 */
export function AppRouter() {
  return (
    <Routes>
      {/* Distraction-free online examination route */}
      <Route
        path="/student/exam/:assignmentId"
        element={
          <ProtectedRoute allowedRoles={['student']}>
            <StudentExamPage />
          </ProtectedRoute>
        }
      />

      {/* Standard layout routes */}
      <Route
        path="*"
        element={
          <MainLayout>
            <Routes>
              <Route path="/" element={<HomePage />} />
              <Route path="/system-status" element={<SystemStatusPage />} />
              <Route path="/register" element={<RegisterPage />} />
              <Route path="/login" element={<LoginPage />} />
              <Route path="/forgot-password" element={<ForgotPasswordPage />} />
              <Route path="/reset-password" element={<ResetPasswordPage />} />
              <Route path="/admin/login" element={<AdminLoginPage />} />
              <Route path="/admin/register" element={<AdminRegisterPage />} />

              <Route
                path="/student"
                element={
                  <ProtectedRoute allowedRoles={['student']}>
                    <StudentDashboardPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/student/analytics"
                element={
                  <ProtectedRoute allowedRoles={['student']}>
                    <StudentAnalyticsPage />
                  </ProtectedRoute>
                }
              />

              <Route
                path="/admin"
                element={
                  <ProtectedRoute allowedRoles={['super_admin', 'admin', 'teacher']}>
                    <AdminOverviewPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/admin/students"
                element={
                  <ProtectedRoute allowedRoles={['super_admin', 'admin', 'teacher']}>
                    <AdminStudentsPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/admin/questions"
                element={
                  <ProtectedRoute allowedRoles={['super_admin', 'admin', 'teacher']}>
                    <AdminQuestionsPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/admin/ai-generator"
                element={
                  <ProtectedRoute allowedRoles={['super_admin', 'admin', 'teacher']}>
                    <AdminAiGeneratorPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/admin/assignments"
                element={
                  <ProtectedRoute allowedRoles={['super_admin', 'admin', 'teacher']}>
                    <AdminAssignmentsPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/admin/examinations"
                element={
                  <ProtectedRoute allowedRoles={['super_admin', 'admin', 'teacher']}>
                    <AdminExaminationsPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/admin/security"
                element={
                  <ProtectedRoute allowedRoles={['super_admin', 'admin', 'teacher']}>
                    <AdminSecurityPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/admin/results"
                element={
                  <ProtectedRoute allowedRoles={['super_admin', 'admin', 'teacher']}>
                    <AdminResultsPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/admin/analytics"
                element={
                  <ProtectedRoute allowedRoles={['super_admin', 'admin', 'teacher']}>
                    <AdminAnalyticsPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/admin/access"
                element={
                  <ProtectedRoute allowedRoles={['super_admin']}>
                    <AdminAccessPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/admin/users"
                element={
                  <ProtectedRoute allowedRoles={['super_admin', 'admin']}>
                    <AdminUsersPage />
                  </ProtectedRoute>
                }
              />

              <Route path="*" element={<NotFoundPage />} />
            </Routes>
          </MainLayout>
        }
      />
    </Routes>
  );
}
