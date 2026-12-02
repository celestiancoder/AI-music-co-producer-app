// Supabase browser client. Auth only. Uses the public publishable key and nothing else (Req 21.23).
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export interface SupabaseConfig {
  url: string;
  publishableKey: string;
}

/** Reads the public config. Returns null when a value is missing so the UI can show a config screen. */
export function readSupabaseConfig(
  env: Record<string, string | undefined> = import.meta.env as Record<string, string | undefined>,
): SupabaseConfig | null {
  const url = (env.VITE_SUPABASE_URL ?? '').trim();
  const publishableKey = (env.VITE_SUPABASE_PUBLISHABLE_KEY ?? '').trim();
  if (url === '' || publishableKey === '') return null;
  return { url, publishableKey };
}

let client: SupabaseClient | null = null;

export function isSupabaseConfigured(): boolean {
  return readSupabaseConfig() !== null;
}

/** Returns the shared client. Throws if the env vars are missing; check isSupabaseConfigured() first. */
export function getSupabase(): SupabaseClient {
  if (client) return client;
  const config = readSupabaseConfig();
  if (!config) throw new Error('Supabase is not configured.');
  client = createClient(config.url, config.publishableKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
  });
  return client;
}

/** Test helper: forget the cached client. */
export function resetSupabaseClientForTests(): void {
  client = null;
}
