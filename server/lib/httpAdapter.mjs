/**
 * Shared Node.js / Vercel Serverless HTTP request adapter for AI backend endpoints.
 */
import process from 'node:process';
import {
  authenticateSupabaseCaller,
  createAuthedSupabaseClient,
} from '../../supabase/functions/_shared/supabaseAuthClient.mjs';

async function readJsonBody(req) {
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
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'authorization, x-client-info, apikey, content-type');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');

    if (req.method === 'OPTIONS') {
      res.statusCode = 204;
      res.end();
      return;
    }

    if (req.method !== 'POST') {
      res.statusCode = 405;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: 'Method Not Allowed. Use POST.' }));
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
        rest = createAuthedSupabaseClient(auth);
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

      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ ok: true, data: result }));
    } catch (err) {
      const statusCode = err?.statusCode || 400;
      res.statusCode = statusCode;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          ok: false,
          error: err?.message || 'Backend workflow error occurred.',
        }),
      );
    }
  };
}
