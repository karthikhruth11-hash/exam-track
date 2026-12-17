import { getDatabase } from '../server/db/sqliteDb.mjs';
import { sendJson, setCorsHeaders } from '../server/lib/httpAdapter.mjs';

export const config = {
  maxDuration: 30,
};

export default async function handler(req, res) {
  setCorsHeaders(res, 'GET, OPTIONS');

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }

  if (req.method !== 'GET') {
    sendJson(res, 405, { ok: false, error: 'Method Not Allowed. Use GET.' });
    return;
  }

  try {
    const db = await getDatabase();
    const row = await db.get('SELECT COUNT(*) AS cnt FROM quiz_sets');
    sendJson(res, 200, {
      ok: true,
      runtime: 'vercel-serverless',
      database: db.dialect,
      engine: db.dialect === 'postgres' ? 'vercel-neon-postgres' : 'node:sqlite',
      quizSets: Number(row?.cnt || 0),
      status: 'ready',
    });
  } catch (err) {
    console.error('[api/health] error:', err);
    sendJson(res, 500, {
      ok: false,
      database: 'postgres',
      error: err?.message || 'Database health check failed.',
    });
  }
}
