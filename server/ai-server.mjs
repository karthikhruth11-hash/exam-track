/**
 * Local Node.js Backend Server for the AI Quiz Generation & Post-Exam Mentor endpoints.
 * Reads server-only AI/Search API keys from .env.server and .env (never exposed to Vite frontend).
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import process from 'node:process';
import { handleAdminUsersRequest } from '../supabase/functions/_shared/adminUsersWorkflow.mjs';
import { buildProviderHealthSummary } from '../supabase/functions/_shared/aiProviderClient.mjs';
import { handleAiAnswerMentorRequest } from '../supabase/functions/_shared/aiAnswerMentorWorkflow.mjs';
import { handleAiQuizEngineRequest } from '../supabase/functions/_shared/aiQuizWorkflow.mjs';
import { handleAiSecurityAnalyzerRequest } from '../supabase/functions/_shared/aiSecurityAnalyzerWorkflow.mjs';
import { createVercelOrNodeHandler } from './lib/httpAdapter.mjs';
import {
  authenticateSupabaseCaller,
  createAuthedSupabaseClient,
  requireStaffCaller,
} from '../supabase/functions/_shared/supabaseAuthClient.mjs';

function loadEnvFile(filePath, override = false) {
  if (!fs.existsSync(filePath)) return;
  const raw = fs.readFileSync(filePath, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    let val = trimmed.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (override || !process.env[key]) {
      process.env[key] = val;
    }
  }
}

const rootDir = process.cwd();
function refreshServerEnv() {
  loadEnvFile(path.join(rootDir, '.env.server'), true);
  loadEnvFile(path.join(rootDir, '.env'), false);
}
refreshServerEnv();

const PORT = Number(process.env.AI_SERVER_PORT || 8787);
const quizEngineHandler = createVercelOrNodeHandler(handleAiQuizEngineRequest);
const answerMentorHandler = createVercelOrNodeHandler(handleAiAnswerMentorRequest);
const securityAnalyzerHandler = createVercelOrNodeHandler(handleAiSecurityAnalyzerRequest);
const adminUsersHandler = createVercelOrNodeHandler(handleAdminUsersRequest);

const server = http.createServer(async (req, res) => {
  refreshServerEnv();
  const urlPath = (req.url || '/').split('?')[0];

  if (urlPath === '/api/ai-health' && req.method === 'GET') {
    try {
      const auth = await authenticateSupabaseCaller(
        req.headers?.authorization,
        process.env,
        req.headers?.['x-client-info'] || '',
      );
      const rest = createAuthedSupabaseClient(auth);
      await requireStaffCaller(rest);
      const summary = buildProviderHealthSummary(process.env);
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          ok: true,
          runtime: 'local-node-backend',
          ...summary,
        }),
      );
    } catch (err) {
      res.statusCode = err?.statusCode || 401;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ ok: false, error: err?.message || 'Unauthorized' }));
    }
    return;
  }

  if (urlPath === '/api/ai-quiz-engine') {
    await quizEngineHandler(req, res);
    return;
  }

  if (urlPath === '/api/ai-answer-mentor') {
    await answerMentorHandler(req, res);
    return;
  }

  if (urlPath === '/api/ai-security-analyzer') {
    await securityAnalyzerHandler(req, res);
    return;
  }

  if (urlPath === '/api/admin-users') {
    await adminUsersHandler(req, res);
    return;
  }

  res.statusCode = 404;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({ error: `Unknown endpoint ${urlPath}` }));
});

// Allow ample time for large 15MB PDF parsing, local Ollama, and live AI calls
server.requestTimeout = 180000;
server.headersTimeout = 60000;
server.keepAliveTimeout = 65000;

server.listen(PORT, '127.0.0.1', () => {
  const caps = buildProviderHealthSummary(process.env);
  console.log(`[ExamTrack AI Server] Listening at http://127.0.0.1:${PORT}`);
  console.log(
    `[ExamTrack AI Server] Providers: Gemini=${caps.hasGemini}, Groq=${caps.hasGroq}, OpenAI=${caps.hasOpenAi}, Ollama=${caps.hasOllama}, Tavily=${caps.hasTavily}, Serper=${caps.hasSerper}`,
  );
});
