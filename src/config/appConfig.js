/**
 * Central application metadata and architectural phase roadmap.
 * Keeps UI labels and phase status consistent across pages.
 */

export const APP_CONFIG = {
  shortName: 'ExamTrack',
  fullName: 'Student Progress Tracking & Online Examination Management System',
  tagline: 'Secure College Assessment, Verification, Scheduling & Analytics Platform',
  currentPhase: 12,
  version: '1.0.0-production-ready',
};

export const CORE_CAPABILITIES = [
  {
    id: 'verification',
    title: 'Student Registration & Verification',
    description:
      'Students register with a unique college roll number and email. Accounts start in Pending Approval until verified by an administrator.',
    icon: 'bi-person-check',
    tone: 'primary',
    phaseLabel: 'Phases 3–4',
  },
  {
    id: 'papers',
    title: 'Three-Set Question Bank (Set A, B, C)',
    description:
      'Three independent 20-question examination sets with CSV import, preview, activation controls, and protected answer keys.',
    icon: 'bi-journal-check',
    tone: 'emerald',
    phaseLabel: 'Phase 5',
  },
  {
    id: 'assignment',
    title: 'Individual Paper Assignment & Randomization',
    description:
      'Admins assign Set A, B, or C per student. Server-side randomization shuffles question and option order independently per attempt.',
    icon: 'bi-shuffle',
    tone: 'slate',
    phaseLabel: 'Phases 6–7',
  },
  {
    id: 'exam-engine',
    title: 'Timed Exams, Autosave & Result Publication',
    description:
      'Authoritative server deadlines, answer autosave, automatic backend evaluation, audited approvals, and Set-wise leaderboards.',
    icon: 'bi-shield-lock',
    tone: 'primary',
    phaseLabel: 'Phases 8–11',
  },
];

export const DEVELOPMENT_PHASES = [
  { phase: 1, title: 'Project setup and folder structure', status: 'completed' },
  { phase: 2, title: 'Supabase configuration and database creation', status: 'completed' },
  { phase: 3, title: 'Student registration and login', status: 'completed' },
  { phase: 4, title: 'Admin authentication and student verification', status: 'completed' },
  { phase: 5, title: 'Question paper creation and management', status: 'completed' },
  { phase: 6, title: 'Individual student paper assignment', status: 'completed' },
  { phase: 7, title: 'Randomization and online examination', status: 'completed' },
  { phase: 8, title: 'Timer, autosave and automatic submission', status: 'completed' },
  { phase: 9, title: 'Evaluation and result publication', status: 'completed' },
  { phase: 10, title: 'Admin and student dashboards', status: 'completed' },
  { phase: 11, title: 'Leaderboard and analytics', status: 'completed' },
  { phase: 12, title: 'Security testing and deployment preparation', status: 'completed' },
];
