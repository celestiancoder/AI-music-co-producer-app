import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NetworkError } from '../../api/httpCall';
import type { StorageAdapter } from '../../api/storageAdapter';
import { RECENT_ERROR_MESSAGE, RECENT_LOADING_MESSAGE, RECENT_WAKING_MESSAGE, RecentProjects } from './RecentProjects';

const page = {
  items: [{ id: 'p1', name: 'Night Drive', revision: 1, updatedAt: '2025-01-01T00:00:00Z' }],
  total: 1,
  page: 1,
  pageSize: 6,
};

function setup(list: StorageAdapter['list']) {
  const adapter = { list } as unknown as StorageAdapter;
  const view = render(<RecentProjects adapter={adapter} onOpenProject={() => {}} openingId={null} notice={null} />);
  return { view };
}

beforeEach(() => vi.useFakeTimers());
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
