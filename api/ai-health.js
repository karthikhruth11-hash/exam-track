import process from 'node:process';
import { buildProviderHealthSummary } from '../supabase/functions/_shared/aiProviderClient.mjs';
import {
  authenticateSupabaseCaller,
  createAuthedSupabaseClient,
  requireStaffCaller,
} from '../supabase/functions/_shared/supabaseAuthClient.mjs';

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'authorization, x-client-info, apikey, content-type');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }

  if (req.method !== 'GET') {
    res.statusCode = 405;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: 'Method Not Allowed' }));
    return;
  }

  try {
    const auth = await authenticateSupabaseCaller(
      req.headers?.authorization,
      process.env,
      req.headers?.['x-client-info'] || '',
    );
    const rest = await createAuthedSupabaseClient(auth);
    await requireStaffCaller(rest);
    const summary = buildProviderHealthSummary(process.env);
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        ok: true,
        runtime: 'vercel-serverless',
        ...summary,
      }),
    );
  } catch (err) {
    res.statusCode = err?.statusCode || 401;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ ok: false, error: err?.message || 'Unauthorized' }));
  }
}
