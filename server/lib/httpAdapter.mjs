/**
 * Shared Node.js HTTP request adapter for local database, AI, security, and admin endpoints.
 */
import process from 'node:process';
import {
  authenticateSupabaseCaller,
  createAuthedSupabaseClient,
} from '../../supabase/functions/_shared/supabaseAuthClient.mjs';

export function setCorsHeaders(res, methods = 'GET, POST, OPTIONS') {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'authorization, x-client-info, apikey, content-type');
  res.setHeader('Access-Control-Allow-Methods', methods);
}

export function sendJson(res, statusCode, payload) {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(payload));
}

export async function readJsonBody(req) {
  if (req.body && typeof req.body === 'object') {
    return req.body;
  }

  const chunks = [];
  let totalBytes = 0;
  const maxBodyBytes = 24 * 1024 * 1024; // 24 MB ceiling for base64-encoded 15 MB subject PDFs

  for await (const chunk of req) {
    totalBytes += chunk.length;
    if (totalBytes > maxBodyBytes) {
      const err = new Error('Request payload exceeds maximum 24 MB upload limit.');
      err.statusCode = 413;
      throw err;
    }
    chunks.push(chunk);
  }

  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  return JSON.parse(raw);
}

export function createVercelOrNodeHandler(
  workflowHandler,
  extraEnv = {},
  { requireAuth = true } = {},
) {
  return async function handler(req, res) {
    setCorsHeaders(res, 'POST, OPTIONS');

    if (req.method === 'OPTIONS') {
      res.statusCode = 204;
      res.end();
      return;
    }

    if (req.method !== 'POST') {
      sendJson(res, 405, { error: 'Method Not Allowed. Use POST.' });
      return;
    }

    const env = { ...process.env, ...extraEnv };
    const authHeader = req.headers?.authorization || '';
    const clientInfoHeader = req.headers?.['x-client-info'] || '';

    try {
      const body = await readJsonBody(req);
      let auth = null;
      let rest = null;

      if (requireAuth) {
        auth = await authenticateSupabaseCaller(authHeader, env, clientInfoHeader);
        rest = await createAuthedSupabaseClient(auth);
        body.createdBy = auth.user.id;
      }

      const result = await workflowHandler({
        rest,
        auth,
        authHeader,
        clientInfoHeader,
        env,
        body,
      });

      sendJson(res, 200, { ok: true, data: result });
    } catch (err) {
      const statusCode = err?.statusCode || 400;
      sendJson(res, statusCode, {
        ok: false,
        error: err?.message || 'Backend workflow error occurred.',
      });
    }
  };
}
