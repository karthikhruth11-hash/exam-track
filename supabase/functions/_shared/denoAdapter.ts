import {
  authenticateSupabaseCaller,
  createAuthedSupabaseClient,
} from './supabaseAuthClient.mjs';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
};

export function serveEdgeWorkflow(
  workflowFn: (ctx: {
    rest: ReturnType<typeof createAuthedSupabaseClient>;
    auth: Awaited<ReturnType<typeof authenticateSupabaseCaller>>;
    authHeader: string | null;
    env: Record<string, string>;
    body: Record<string, unknown>;
  }) => Promise<unknown>,
) {
  // @ts-expect-error Deno global available in Supabase Edge Runtime
  Deno.serve(async (req: Request) => {
    if (req.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    if (req.method !== 'POST') {
      return new Response(JSON.stringify({ ok: false, error: 'Method Not Allowed. Use POST.' }), {
        status: 405,
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      });
    }

    // @ts-expect-error Deno global available in Supabase Edge Runtime
    const env: Record<string, string> = Deno.env.toObject();

    try {
      const authHeader = req.headers.get('authorization');
      const clientInfoHeader = req.headers.get('x-client-info') || '';
      const auth = await authenticateSupabaseCaller(authHeader, env, clientInfoHeader);
      const rest = createAuthedSupabaseClient(auth);
      const body = await req.json().catch(() => ({}));
      body.createdBy = auth.user.id;

      const data = await workflowFn({ rest, auth, authHeader, env, body });
      return new Response(JSON.stringify({ ok: true, data }), {
        status: 200,
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      });
    } catch (err: unknown) {
      const errorObj = err as { statusCode?: number; message?: string };
      return new Response(
        JSON.stringify({
          ok: false,
          error: errorObj?.message || 'Edge Function workflow error.',
        }),
        {
          status: errorObj?.statusCode || 400,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        },
      );
    }
  });
}
