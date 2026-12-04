// Req 17.6: when the API cannot be reached, "saving unavailable" appears within 2 seconds and the
// in-memory project stays as it was. No real network: fetch is a fake that never answers.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSaveController, saveStatusText } from './saveController';
import { getState } from '../../store/projectStore';
import { createApiClient, type AuthLike } from '../../api/client';
import { STORAGE_TIMEOUT_MS } from '../../api/httpCall';
import { ApiStorageAdapter, NetworkError } from '../../api/storageAdapter';

const auth: AuthLike = {
  getSession: async () => ({ data: { session: { access_token: 't' } } }),
  refreshSession: async () => ({ data: { session: null }, error: new Error('x') }),
  signOut: async () => ({}),
};

function hangingAdapter() {
  const fetchFn = vi.fn(
    (req: Request) =>
      new Promise<Response>((_, reject) => {
        req.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      }),
  );
  const client = createApiClient({ baseUrl: 'http://x', auth: () => auth, fetch: fetchFn as unknown as typeof fetch });
  return new ApiStorageAdapter(client);
}

describe('unreachable API', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('the storage timeout is at most 2 seconds', () => {
    expect(STORAGE_TIMEOUT_MS).toBeLessThanOrEqual(2000);
  });

  it('a request that never answers fails with NetworkError after the timeout, not before', async () => {
    const adapter = hangingAdapter();
    const result = adapter.get('11111111-1111-4111-8111-111111111111').catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(STORAGE_TIMEOUT_MS - 1);
    let settled = false;
    void result.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toBeInstanceOf(NetworkError);
  });

  it('Save shows "saving unavailable" within 2 seconds and leaves the project unchanged', async () => {
    const before = getState().doc;
    const controller = createSaveController(hangingAdapter());
    const pending = controller.save();
    await vi.advanceTimersByTimeAsync(2000);
    await pending;
    expect(controller.getSnapshot().phase).toBe('unavailable');
    expect(saveStatusText(controller.getSnapshot(), true)).toBe('saving unavailable');
    expect(getState().doc).toBe(before);
  });
});
