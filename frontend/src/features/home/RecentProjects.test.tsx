import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NetworkError } from '../../api/httpCall';
import type { StorageAdapter } from '../../api/storageAdapter';
import { RECENT_CACHE_TTL_MS, clearAllRecentCaches, writeRecentCache } from '../../api/recentProjectsCache';
import { RECENT_ERROR_MESSAGE, RECENT_LOADING_MESSAGE, RECENT_WAKING_MESSAGE, RecentProjects } from './RecentProjects';

const page = {
  items: [{ id: 'p1', name: 'Night Drive', revision: 1, updatedAt: '2025-01-01T00:00:00Z' }],
  total: 1,
  page: 1,
  pageSize: 6,
};

function setup(list: StorageAdapter['list'], userId = 'u1') {
  const adapter = { list } as unknown as StorageAdapter;
  const view = render(
    <RecentProjects adapter={adapter} userId={userId} onOpenProject={() => {}} openingId={null} notice={null} />,
  );
  return { view };
}

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

describe('RecentProjects auto-retry', () => {
  it('retries after one failure and never shows the error', async () => {
    const list = vi.fn().mockRejectedValueOnce(new NetworkError()).mockResolvedValue(page);
    setup(list);
    await act(async () => {});
    expect(screen.queryByText(RECENT_ERROR_MESSAGE)).toBeNull();
    expect(screen.getByText(RECENT_WAKING_MESSAGE)).toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    expect(screen.getByRole('button', { name: 'Open Night Drive' })).toBeInTheDocument();
    expect(screen.queryByText(RECENT_ERROR_MESSAGE)).toBeNull();
    expect(list).toHaveBeenCalledTimes(2);
  });

  it('shows the error with Retry after three failures', async () => {
    const list = vi.fn().mockRejectedValue(new NetworkError());
    setup(list);
    await act(async () => {});
    expect(screen.getByText(RECENT_WAKING_MESSAGE)).toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    expect(screen.queryByText(RECENT_ERROR_MESSAGE)).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(list).toHaveBeenCalledTimes(3);
    expect(screen.getByText(RECENT_ERROR_MESSAGE)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(screen.queryByText(RECENT_LOADING_MESSAGE)).toBeNull();
  });

  it('cancels pending retries on unmount', async () => {
    const list = vi.fn().mockRejectedValue(new NetworkError());
    const { view } = setup(list);
    await act(async () => {});
    view.unmount();
    await vi.advanceTimersByTimeAsync(10000);
    expect(list).toHaveBeenCalledTimes(1);
  });
});

describe('RecentProjects 1-hour cache', () => {
  const cachedItem = { id: 'c1', name: 'Cached Song', revision: 1, updatedAt: '2025-01-01T00:00:00Z' };

  it('shows the cached list at once, then replaces it with the fresh list', async () => {
    writeRecentCache('u1', [cachedItem]);
    let resolve!: (v: typeof page) => void;
    const list = vi.fn().mockReturnValue(new Promise((r) => (resolve = r)));
    setup(list);
    expect(screen.getByRole('button', { name: 'Open Cached Song' })).toBeInTheDocument();
    expect(screen.queryByText(RECENT_LOADING_MESSAGE)).toBeNull();
    await act(async () => resolve(page));
    expect(screen.queryByRole('button', { name: 'Open Cached Song' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Open Night Drive' })).toBeInTheDocument();
  });

  it('keeps the cached cards and shows no error when the background refresh fails', async () => {
    writeRecentCache('u1', [cachedItem]);
    const list = vi.fn().mockRejectedValue(new NetworkError());
    setup(list);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10000);
    });
    expect(screen.getByRole('button', { name: 'Open Cached Song' })).toBeInTheDocument();
    expect(screen.queryByText(RECENT_ERROR_MESSAGE)).toBeNull();
    expect(list).toHaveBeenCalledTimes(1);
  });

  it('ignores a cache entry older than one hour', async () => {
    writeRecentCache('u1', [cachedItem], Date.now() - RECENT_CACHE_TTL_MS - 1);
    setup(vi.fn().mockReturnValue(new Promise(() => {})));
    expect(screen.getByText(RECENT_LOADING_MESSAGE)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Open Cached Song' })).toBeNull();
  });

  it('keeps the list per user', () => {
    writeRecentCache('u1', [cachedItem]);
    setup(vi.fn().mockReturnValue(new Promise(() => {})), 'u2');
    expect(screen.queryByRole('button', { name: 'Open Cached Song' })).toBeNull();
    expect(screen.getByText(RECENT_LOADING_MESSAGE)).toBeInTheDocument();
  });

  it('stores the fresh list after a successful load', async () => {
    setup(vi.fn().mockResolvedValue(page));
    await act(async () => {});
    const raw = JSON.parse(localStorage.getItem('loopmate:recent:u1') ?? '{}');
    expect(raw.items).toEqual(page.items);
  });

  it('clearAllRecentCaches removes every user entry', () => {
    writeRecentCache('u1', [cachedItem]);
    writeRecentCache('u2', [cachedItem]);
    clearAllRecentCaches();
    expect(localStorage.getItem('loopmate:recent:u1')).toBeNull();
    expect(localStorage.getItem('loopmate:recent:u2')).toBeNull();
  });
});
