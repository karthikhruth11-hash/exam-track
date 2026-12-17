import { resolveCallerFromSessionToken } from '../server/db/authRepo.mjs';
import { runTableQuery } from '../server/db/queryEngine.mjs';
import { getDatabase } from '../server/db/sqliteDb.mjs';
import { readJsonBody, sendJson, setCorsHeaders } from '../server/lib/httpAdapter.mjs';
import { extractSessionToken } from '../supabase/functions/_shared/supabaseAuthClient.mjs';

export const config = {
  maxDuration: 30,
};

export default async function handler(req, res) {
  setCorsHeaders(res, 'POST, OPTIONS');

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }

  if (req.method !== 'POST') {
    sendJson(res, 405, {
      data: null,
      error: { message: 'Method Not Allowed. Use POST.', status: 405 },
    });
    return;
  }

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
    if (statusCode >= 500) {
      console.error('[api/query] error:', err);
    }
    sendJson(res, statusCode, {
      data: null,
      error: {
        message: err?.message || 'Database query error.',
        status: statusCode,
      },
    });
  }
}
