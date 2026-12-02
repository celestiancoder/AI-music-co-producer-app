// Req 21.7, 21.11, 12.19, 18.12: token on every request, one refresh retry, AuthExpiredError, no secrets.
import { describe, expect, it, vi } from 'vitest';
import { AuthExpiredError, createApiClient, resolveBaseUrl, type AuthLike } from './client';

function fakeAuth(tokens: { current: string | null; refreshed?: string | null; refreshError?: boolean }) {
  const auth = {
    getSession: vi.fn(async () => ({ data: { session: tokens.current ? { access_token: tokens.current } : null } })),
    refreshSession: vi.fn(async () => ({
      data: { session: tokens.refreshed ? { access_token: tokens.refreshed } : null },
      error: tokens.refreshError ? new Error('x') : null,
    })),
    signOut: vi.fn(async () => ({})),
  };
  return auth satisfies AuthLike;
}

function json(status: number, body: unknown = {}) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

const calls = (f: ReturnType<typeof vi.fn>) => f.mock.calls.map((c) => c[0] as Request);
const nth = (f: ReturnType<typeof vi.fn>, i: number): Request => {
  const r = calls(f)[i];
  if (!r) throw new Error(`no request #${i}`);
  return r;
};

describe('api client', () => {
  it('reads the token on every request and sends it as a Bearer header', async () => {
    const auth = fakeAuth({ current: 't1' });
    const f = vi.fn(async () => json(200, { status: 'ok' }));
    const api = createApiClient({ baseUrl: 'http://x', auth: () => auth, fetch: f as unknown as typeof fetch });
    await api.GET('/api/v1/health');
    auth.getSession.mockResolvedValueOnce({ data: { session: { access_token: 't2' } } });
    await api.GET('/api/v1/health');
    expect(nth(f, 0).url).toBe('http://x/api/v1/health');
    expect(nth(f, 0).headers.get('Authorization')).toBe('Bearer t1');
    expect(nth(f, 1).headers.get('Authorization')).toBe('Bearer t2');
    expect(auth.getSession).toHaveBeenCalledTimes(2);
  });

  it('on 401 refreshes once and retries with the new token', async () => {
    const auth = fakeAuth({ current: 'old', refreshed: 'new' });
    const f = vi.fn().mockResolvedValueOnce(json(401)).mockResolvedValueOnce(json(200, { status: 'ok' }));
    const api = createApiClient({ baseUrl: 'http://x', auth: () => auth, fetch: f as unknown as typeof fetch });
    const res = await api.GET('/api/v1/health');
    expect(res.response.status).toBe(200);
    expect(auth.refreshSession).toHaveBeenCalledTimes(1);
    expect(f).toHaveBeenCalledTimes(2);
    expect(nth(f, 1).headers.get('Authorization')).toBe('Bearer new');
    expect(auth.signOut).not.toHaveBeenCalled();
  });

  it('on 401 twice throws AuthExpiredError and signs out, retrying only once', async () => {
    const auth = fakeAuth({ current: 'old', refreshed: 'new' });
    const f = vi.fn(async () => json(401));
    const api = createApiClient({ baseUrl: 'http://x', auth: () => auth, fetch: f as unknown as typeof fetch });
    await expect(api.GET('/api/v1/health')).rejects.toBeInstanceOf(AuthExpiredError);
    expect(f).toHaveBeenCalledTimes(2);
    expect(auth.refreshSession).toHaveBeenCalledTimes(1);
    expect(auth.signOut).toHaveBeenCalledTimes(1);
  });

  it('throws AuthExpiredError when the refresh itself fails, without a second request', async () => {
    const auth = fakeAuth({ current: 'old', refreshError: true });
    const f = vi.fn(async () => json(401));
    const api = createApiClient({ baseUrl: 'http://x', auth: () => auth, fetch: f as unknown as typeof fetch });
    await expect(api.GET('/api/v1/me')).rejects.toBeInstanceOf(AuthExpiredError);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('sends no secret-bearing headers and no cookies, only the user access token', async () => {
    const auth = fakeAuth({ current: 'user-token' });
    const f = vi.fn(async () => json(200, { status: 'ok' }));
    const api = createApiClient({ baseUrl: 'http://x', auth: () => auth, fetch: f as unknown as typeof fetch });
    await api.GET('/api/v1/health');
    const req = nth(f, 0);
    const names = [...req.headers.keys()];
    expect(names).not.toContain('apikey');
    expect(names).not.toContain('x-api-key');
    expect(names).not.toContain('cookie');
    expect(JSON.stringify([...req.headers.entries()])).not.toMatch(/service|secret|gemini/i);
    expect(req.url).not.toMatch(/token|key/i);
  });

  it('resolves the base URL from VITE_API_BASE_URL with a default', () => {
    expect(resolveBaseUrl({})).toBe('http://localhost:8000');
    expect(resolveBaseUrl({ VITE_API_BASE_URL: 'https://api.example.com/' })).toBe('https://api.example.com');
  });
});
