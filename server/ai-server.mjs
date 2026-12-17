/**
 * Local Node.js Backend Server for the SQLite Examination Database, Auth/Session RPCs,
 * Dynamic Security Protocol, AI Quiz Generation, and Post-Exam Mentor endpoints.
 * Reads server-only AI/Search/Admin credentials from .env.server and .env.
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
import {
  authenticateSupabaseCaller,
  createAuthedSupabaseClient,
  extractSessionToken,
  requireStaffCaller,
} from '../supabase/functions/_shared/supabaseAuthClient.mjs';
import { resolveCallerFromSessionToken } from './db/authRepo.mjs';
import { runTableQuery } from './db/queryEngine.mjs';
import { executeLocalRpc } from './db/rpcRouter.mjs';
import { getDatabase, getDbPath } from './db/sqliteDb.mjs';
import { createVercelOrNodeHandler, readJsonBody, sendJson, setCorsHeaders } from './lib/httpAdapter.mjs';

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
const INITIAL_EXPLICIT_PORT = process.env.AI_SERVER_PORT;
const INITIAL_EXPLICIT_DB_PATH = process.env.EXAMTRACK_DB_PATH;
function refreshServerEnv() {
  loadEnvFile(path.join(rootDir, '.env.server'), true);
  if (!INITIAL_EXPLICIT_DB_PATH) {
    loadEnvFile(path.join(rootDir, '.env.local'), true);
  }
  loadEnvFile(path.join(rootDir, '.env'), false);
  if (INITIAL_EXPLICIT_PORT) process.env.AI_SERVER_PORT = INITIAL_EXPLICIT_PORT;
  if (INITIAL_EXPLICIT_DB_PATH) process.env.EXAMTRACK_DB_PATH = INITIAL_EXPLICIT_DB_PATH;
}
refreshServerEnv();

// Initialize database schema + 3 baseline question paper sets on server startup
const startupDb = await getDatabase();
const startupRow = await startupDb.get('SELECT COUNT(*) AS cnt FROM quiz_sets');
const startupQuizSetCount = Number(startupRow?.cnt || 0);

const PORT = Number(process.env.AI_SERVER_PORT || 8787);
const quizEngineHandler = createVercelOrNodeHandler(handleAiQuizEngineRequest);
const answerMentorHandler = createVercelOrNodeHandler(handleAiAnswerMentorRequest);
const securityAnalyzerHandler = createVercelOrNodeHandler(handleAiSecurityAnalyzerRequest);
const adminUsersHandler = createVercelOrNodeHandler(handleAdminUsersRequest);

const server = http.createServer(async (req, res) => {
  refreshServerEnv();
  const urlPath = (req.url || '/').split('?')[0];
  setCorsHeaders(res, 'GET, POST, OPTIONS');

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }

  if (urlPath === '/api/health' && req.method === 'GET') {
    try {
      const db = await getDatabase();
      const row = await db.get('SELECT COUNT(*) AS cnt FROM quiz_sets');
      sendJson(res, 200, {
        ok: true,
        runtime: 'local-node-backend',
        database: db.dialect,
        engine: db.dialect === 'postgres' ? 'vercel-neon-postgres' : 'node:sqlite',
        quizSets: Number(row?.cnt || 0),
        status: 'ready',
      });
    } catch (err) {
      sendJson(res, 500, {
        ok: false,
        database: 'sqlite',
        error: err?.message || 'SQLite health check failed.',
      });
    }
    return;
  }

  if (urlPath === '/api/ai-health' && req.method === 'GET') {
    try {
      const auth = await authenticateSupabaseCaller(
        req.headers?.authorization,
        process.env,
        req.headers?.['x-client-info'] || '',
      );
      const rest = await createAuthedSupabaseClient(auth);
      await requireStaffCaller(rest);
      const summary = buildProviderHealthSummary(process.env);
      sendJson(res, 200, {
        ok: true,
        runtime: 'local-node-backend',
        ...summary,
      });
    } catch (err) {
      sendJson(res, err?.statusCode || 401, {
        ok: false,
        error: err?.message || 'Unauthorized',
      });
    }
    return;
  }

  if (urlPath.startsWith('/api/rpc/') && req.method === 'POST') {
    const fnName = decodeURIComponent(urlPath.slice('/api/rpc/'.length)).replace(/\/+$/, '');
    try {
      const params = await readJsonBody(req);
      const token = extractSessionToken(
        req.headers?.authorization || '',
        req.headers?.['x-client-info'] || '',
      );
      const db = await getDatabase();
      const caller = await resolveCallerFromSessionToken(db, token);
      const data = await executeLocalRpc(db, caller, fnName, params);
      sendJson(res, 200, { data, error: null });
    } catch (err) {
      const statusCode = err?.statusCode || 400;
      sendJson(res, statusCode, {
        data: null,
        error: {
          message: err?.message || 'Local database RPC error.',
          status: statusCode,
        },
      });
    }
    return;
  }

  if (urlPath === '/api/query' && req.method === 'POST') {
    try {
      const request = await readJsonBody(req);
      const token = extractSessionToken(
        req.headers?.authorization || '',
        req.headers?.['x-client-info'] || '',
      );
      const db = await getDatabase();
      const caller = await resolveCallerFromSessionToken(db, token);
      const data = await runTableQuery(db, caller, request);
      sendJson(res, 200, { data, error: null });
    } catch (err) {
      const statusCode = err?.statusCode || 400;
      sendJson(res, statusCode, {
        data: null,
        error: {
          message: err?.message || 'Local database query error.',
          status: statusCode,
        },
      });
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

  sendJson(res, 404, { error: `Unknown endpoint ${urlPath}` });
});

// Allow ample time for large 15MB PDF parsing, local Ollama, and live AI calls
server.requestTimeout = 180000;
server.headersTimeout = 60000;
server.keepAliveTimeout = 65000;

server.listen(PORT, '127.0.0.1', () => {
  const caps = buildProviderHealthSummary(process.env);
  console.log(`[ExamTrack Backend] Listening at http://127.0.0.1:${PORT}`);
  console.log(`[ExamTrack SQLite] Database ready at ${getDbPath()} (Quiz Sets: ${startupQuizSetCount})`);
  console.log(
    `[ExamTrack AI Server] Providers: Gemini=${caps.hasGemini}, Groq=${caps.hasGroq}, OpenAI=${caps.hasOpenAi}, Ollama=${caps.hasOllama}, Tavily=${caps.hasTavily}, Serper=${caps.hasSerper}`,
  );
});
