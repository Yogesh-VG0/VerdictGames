import { PostgrestClient } from "@supabase/postgrest-js";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "./types";
import { homepageSignal } from '@/lib/services/homepage-budget';

export const PUBLIC_SUPABASE_FETCH_TIMEOUT_MS = 5_000;

let _publicClient: PostgrestClient<Database> | null = null;

export function hasPublicSupabaseEnv() {
  return Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
}

export function getPublicSupabase(): Pick<SupabaseClient<Database>, 'from' | 'rpc'> {
  if (_publicClient) return _publicClient;

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!url || !key) {
    throw new Error(
      "Missing NEXT_PUBLIC_SUPABASE_URL or NEXT_PUBLIC_SUPABASE_ANON_KEY environment variables."
    );
  }

  // Public routes never need a session, storage, realtime or an auth listener.
  const base = new URL(url);
  if (!base.pathname.endsWith('/')) base.pathname += '/';
  _publicClient = new PostgrestClient<Database>(new URL('rest/v1', base).href, {
    schema: 'public',
    headers: { apikey: key, Authorization: 'Bearer ' + key },
    fetch: (input, init) => fetch(input, {
      ...init,
      signal: homepageSignal(init?.signal
        ? AbortSignal.any([init.signal, AbortSignal.timeout(PUBLIC_SUPABASE_FETCH_TIMEOUT_MS)])
        : AbortSignal.timeout(PUBLIC_SUPABASE_FETCH_TIMEOUT_MS)),
    }),
  });

  return _publicClient;
}
