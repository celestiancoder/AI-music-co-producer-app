// Typed API client (Req 21.7, 21.11, 12.19, 18.12).
// The access token is read from the Supabase client on EVERY request. This module keeps no copy of it
// and stores nothing. On a 401 it refreshes the session once and retries once. If that still fails it
// signs out and throws AuthExpiredError. It never touches the Project store, so unsaved work stays.
import createClient from 'openapi-fetch';
import { getSupabase } from '../auth/supabaseClient';
import type { paths } from './generated/schema';

/** The generated paths already start with /api/v1, so the base URL is only the host. */
export const DEFAULT_API_BASE_URL = 'http://localhost:8000';

/** Thrown when the user's session can no longer be used. The UI should send the user to sign-in. */
export class AuthExpiredError extends Error {
  constructor(message = 'Your session has expired. Please sign in again.') {
    super(message);
    this.name = 'AuthExpiredError';
  }
}

/** The small part of the Supabase auth API this client needs. */
export interface AuthLike {
  getSession(): Promise<{ data: { session: { access_token: string } | null } }>;
  refreshSession(): Promise<{ data: { session: { access_token: string } | null }; error: unknown }>;
  signOut(): Promise<unknown>;
}

export interface ApiClientOptions {
  baseUrl?: string;
  /** Defaults to the shared Supabase client's auth. Tests pass a fake. */
  auth?: () => AuthLike;
  /** Defaults to the global fetch, looked up at call time. */
  fetch?: typeof fetch;
}

export function resolveBaseUrl(env: Record<string, string | undefined> = import.meta.env as Record<string, string | undefined>): string {
  const raw = (env.VITE_API_BASE_URL ?? '').trim();
  return (raw === '' ? DEFAULT_API_BASE_URL : raw).replace(/\/+$/, '');
}

export function createApiClient(options: ApiClientOptions = {}) {
  const getAuth = options.auth ?? (() => getSupabase().auth as unknown as AuthLike);
  const doFetch = (req: Request) => (options.fetch ?? globalThis.fetch)(req);

  async function currentToken(auth: AuthLike): Promise<string | null> {
    const { data } = await auth.getSession();
    return data.session?.access_token ?? null;
  }

  function withToken(req: Request, token: string | null): Request {
    const next = req.clone();
    if (token) next.headers.set('Authorization', `Bearer ${token}`);
    else next.headers.delete('Authorization');
    return next;
  }

  async function expire(auth: AuthLike): Promise<never> {
    try {
      await auth.signOut();
    } catch {
      // Sign-out failing must not hide the real problem.
    }
    throw new AuthExpiredError();
  }

  const authedFetch = async (input: Request): Promise<Response> => {
    const auth = getAuth();
    const retryCopy = input.clone(); // body can only be read once
    const first = await doFetch(withToken(input, await currentToken(auth)));
    if (first.status !== 401) return first;

    const refreshed = await auth
      .refreshSession()
      .then(({ data, error }) => (error ? null : (data.session?.access_token ?? null)))
      .catch(() => null);
    if (!refreshed) return expire(auth);

    const second = await doFetch(withToken(retryCopy, refreshed));
    if (second.status === 401) return expire(auth);
    return second;
  };

  return createClient<paths>({
    baseUrl: options.baseUrl ?? resolveBaseUrl(),
    fetch: authedFetch,
  });
}

export type ApiClient = ReturnType<typeof createApiClient>;

let shared: ApiClient | null = null;

/** The app-wide client, created on first use. */
export function getApiClient(): ApiClient {
  shared ??= createApiClient();
  return shared;
}
