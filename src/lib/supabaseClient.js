/**
 * Unified Database Client Adapter exporting the Backend API client.
 * Connects via /api to PostgreSQL on Vercel (Neon) or local database in offline development.
 */
import { checkLocalBackendHealth, localDbClient } from '@/lib/localDbClient';

export const isSupabaseConfigured = true;
export const supabase = localDbClient;

export function getSupabaseConfigStatus() {
  return {
    isConfigured: true,
    maskedHost: 'PostgreSQL Database (via /api)',
    mode: 'postgresql-api',
    storageAvailable: typeof window !== 'undefined' && Boolean(window.localStorage),
    client: localDbClient,
  };
}

export { checkLocalBackendHealth, localDbClient };
