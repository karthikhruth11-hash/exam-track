# Student Progress Tracking & Online Examination Management System (`ExamTrack`)

A production-ready college examination and student progress tracking platform built with **React.js + Vite**, **Bootstrap 5**, **Recharts**, and **Supabase (PostgreSQL, Authentication, Row Level Security, and Server-Side RPCs)**.

> **Database migration in progress:** a server-only MongoDB Atlas connection is being introduced for the staged backend migration. The existing application still uses Supabase for its current data and authentication flows; do not remove Supabase configuration or migrations until those flows have been ported and the data migration has been completed.

## Implemented Modules (Phases 1–12)

- **Student Registration & Verification**: Unique Roll Number and Email validation, Supabase Auth, `pending_approval` account gating, and administrator verification workflow (`approve`, `reject`, `suspend`, `reactivate`).
- **Role-Based Staff Access**: Primary administrator approval flow for newly registered faculty and teachers (`staff_profiles`, `user_roles`).
- **Three-Set Question Bank (Set A, Set B, Set C)**: Full MCQ CRUD, CSV import, activation toggles, question count tracking, and isolated answer keys (`correct_option` inaccessible to students before publication).
- **Individual & Bulk Paper Assignment**: Assign Set A, B, or C per student or in bulk with post-start locking and audited override trail.
- **Server-Side Randomization & Timed Exam Engine**: Unique per-attempt shuffled question and option orders persisted in `quiz_attempts`, authoritative server deadlines, batch autosave with offline recovery, and automatic timer expiry submission.
- **Automatic Evaluation & Result Publication**: Trigger-driven backend scoring (`exam_results`), teacher inspection, audited mark corrections, individual/bulk Approve → Publish workflow, CSV report export, and student post-publication answer-key review.
- **Admin & Student Dashboards**: Live PostgreSQL KPIs, student pending/completed tracking, privacy-safe Quiz History, Performance Summary, and individual student exam history.
- **Set-Wise & Overall Leaderboards + Recharts Analytics**: Set A, Set B, Set C, and Overall rankings sorted descending with earliest submission tie-breaker (zero email exposure) plus interactive Recharts visualizations.
- **Security Hardening & Deployment Readiness**: Full PostgreSQL RLS, revoked anonymous RPC privileges, automated static/live security audit script (`npm run security:check` / `npm run security:live`), and Vercel SPA + security header configuration ([vercel.json](vercel.json)).
- **Additive AI-Powered Automatic Quiz Generation & Post-Exam Learning System**: Admin topic input, live online research (Gemini Google Search Grounding, Tavily/Serper, Wikipedia/DuckDuckGo/StackExchange), optional PDF/notes/OCR parsing, automatic non-duplicate Set A/B/C (`20 + 20 + 20 = 60` questions) creation & validation, manual review/edit/regeneration before approval, and post-exam AI incorrect-answer study coach & practice questions unlocked strictly after result publication.

## Environment Setup

Copy `.env.example` to `.env` and fill in your Supabase public project credentials (never commit `.env` and never put any `service_role` key in frontend code):

```env
VITE_SUPABASE_URL=https://your-project-ref.supabase.co
VITE_SUPABASE_ANON_KEY=your-supabase-publishable-anon-key
VITE_APP_NAME="Student Progress Tracking & Online Examination Management System"
```

## Database Setup Order (Supabase SQL Editor)

Execute migrations in order from `supabase/migrations/`:

1. `001_initial_schema.sql`
2. `002_rls_and_functions.sql`
3. `003_seed_quiz_sets.sql`
4. `004_admin_student_verification.sql`
5. `004b_super_admin_and_staff_management.sql`
6. `004c_staff_registration_approval.sql`
7. `005_question_paper_management.sql`
8. `006_paper_assignments.sql`
9. `007_randomization_and_exam_session.sql`
10. `008_exam_monitoring_and_autosave.sql`
11. `009_evaluation_and_results.sql`
12. `010_dashboards_and_history.sql`
13. `011_leaderboard_and_analytics.sql`
14. `012_security_hardening_and_audit.sql`
15. `013_ai_quiz_generation_system.sql`
16. `014_ai_subject_pdf_library.sql`
17. `015_dynamic_exam_security_protocol.sql`
18. `016_enterprise_exam_security_phase2.sql`
19. `017_auto_approve_student_accounts.sql`
20. `018_admin_user_lifecycle_security.sql`

## Optional AI Backend Environment Variables (`.env.server`)

AI API keys are strictly server-side (never use `VITE_` prefixes). Copy `.env.server.example` to `.env.server` for local backend execution, or add the same variables in Supabase Edge Function Secrets / Vercel Environment Variables:

The Atlas connection is server-only. Configure `MONGODB_URI` and `MONGODB_DATABASE` in `.env.server` locally and in the backend deployment environment. Never expose the Atlas URI through a `VITE_` variable or commit it. The current Supabase-backed features remain active during the migration.

- `GEMINI_API_KEY` (Google AI Studio / Gemini; supports LLM generation, Google Search grounding, and PDF/image OCR)
- `GROQ_API_KEY` / `GROQ_MODEL` (Groq ultra-fast inference)
- `OLLAMA_BASE_URL` / `OLLAMA_MODEL` / `OLLAMA_API_KEY` (Local Ollama server at `http://localhost:11434` and/or Ollama Cloud)
- `OPENAI_API_KEY` (Optional OpenAI fallback provider)
- `TAVILY_API_KEY` / `SERPER_API_KEY` (Optional additional web search providers)

## Local Commands

```powershell
# Install dependencies
npm install

# Run local Vite frontend server
npm run dev

# Run local Node AI backend server (reads .env.server)
npm run ai:server

# Run AI pipeline unit tests
npm run test:ai

# Run ESLint code quality checks
npm run lint

# Build production bundle
npm run build

# Run static security & deployment hygiene audit
npm run security:check

# Run exam security protocol unit & integration tests
npm run test:security
npm run test:security2

# Build static bundle configured for GitHub Pages subpath (/exam-track/)
npm run build:gh-pages

# Run live anonymous RLS probe against configured Supabase backend
npm run security:live
```

## Deployment Preparation (GitHub Pages & Vercel)

- **GitHub Pages (Frontend Static Hosting):** [`.github/workflows/deploy-gh-pages.yml`](.github/workflows/deploy-gh-pages.yml) and `npm run build:gh-pages` build the SPA for `/exam-track/` cleanly. Note that GitHub Pages hosts static frontend assets only — core auth, exams, security monitoring, grading, and analytics run directly against Supabase PostgreSQL over HTTPS, while `/api/*` AI routes require either Vercel/Node backend hosting or deployed Supabase Edge Functions (`ai-quiz-engine`, `ai-answer-mentor`, `ai-security-analyzer`, `ai-health`).
- **Vercel (Full Frontend + Serverless AI API):** [vercel.json](vercel.json) configures SPA routing fallback (`/(.*) -> /index.html`), `/api/*` serverless execution, and strict HTTP security headers (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`).
- Never commit `.env` or `.env.server`. Configure `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` in GitHub Repository Variables/Secrets or Vercel Environment Variables, and add your deployed URL to **Supabase Authentication → URL Configuration** (`Site URL` and `Redirect URLs`).
