import { buildProviderHealthSummary } from '../_shared/aiProviderClient.mjs';
import {
  authenticateSupabaseCaller,
  createAuthedSupabaseClient,
  requireStaffCaller,
} from '../_shared/supabaseAuthClient.mjs';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};

// @ts-expect-error Deno global available in Supabase Edge Runtime
Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  // @ts-expect-error Deno global available in Supabase Edge Runtime
  const env: Record<string, string> = Deno.env.toObject();

  try {
    const auth = await authenticateSupabaseCaller(
      req.headers.get('authorization'),
      env,
      req.headers.get('x-client-info') || '',
    );
    const rest = createAuthedSupabaseClient(auth);
    await requireStaffCaller(rest);
    const summary = buildProviderHealthSummary(env);

    return new Response(
      JSON.stringify({
        ok: true,
        runtime: 'supabase-edge-function',
        ...summary,
      }),
      { status: 200, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } },
    );
  } catch (err: unknown) {
    const errorObj = err as { statusCode?: number; message?: string };
    return new Response(
      JSON.stringify({ ok: false, error: errorObj?.message || 'Unauthorized' }),
      {
        status: errorObj?.statusCode || 401,
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      },
    );
  }
});
