import { resolveCallerFromSessionToken } from '../../server/db/authRepo.mjs';
import { executeLocalRpc } from '../../server/db/rpcRouter.mjs';
import { getDatabase } from '../../server/db/sqliteDb.mjs';
import { readJsonBody, sendJson, setCorsHeaders } from '../../server/lib/httpAdapter.mjs';
import { extractSessionToken } from '../../supabase/functions/_shared/supabaseAuthClient.mjs';

export const config = {
  maxDuration: 60,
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

  const rawParam = req.query?.fnName;
  const fromPath = decodeURIComponent(
    String((req.url || '/').split('?')[0]).replace(/^\/api\/rpc\//, '').replace(/\/+$/, ''),
  );
  const fnName = String(Array.isArray(rawParam) ? rawParam[0] : rawParam || fromPath).trim();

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
    if (statusCode >= 500) {
      console.error(`[api/rpc/${fnName}] error:`, err);
    }
    sendJson(res, statusCode, {
      data: null,
      error: {
        message: err?.message || 'Database RPC error.',
        status: statusCode,
      },
    });
  }
}
