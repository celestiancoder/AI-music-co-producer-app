import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { StrictMode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NetworkError, type StorageAdapter } from '../api/storageAdapter';
import type { ProjectDocument, StoredProject } from '../domain/types';
import { newProject } from '../store/actions';
import { createDefaultDocument, getState } from '../store/projectStore';
import { createSaveController, STARTER_PROJECT_NAME } from '../features/projects/saveController';
import { HINT_STEPS } from '../features/studio/hintSteps';
import { resetStarterCheck, StarterHint } from './StarterHint';

const stored: StoredProject = {
  id: 'starter-1',
  name: STARTER_PROJECT_NAME,
  revision: 1,
  createdAt: '2025-01-01T00:00:00Z',
  updatedAt: '2025-01-01T00:00:00Z',
  document: createDefaultDocument() as ProjectDocument,
};

function makeAdapter(total: number, listError?: Error) {
  const adapter: StorageAdapter = {
    list: listError
      ? vi.fn().mockRejectedValue(listError)
      : vi.fn().mockResolvedValue({ items: [], total, page: 1, pageSize: 1 }),
    get: vi.fn(),
    create: vi.fn().mockResolvedValue(stored),
    save: vi.fn(),
    rename: vi.fn(),
    duplicate: vi.fn(),
    remove: vi.fn(),
  };
  return { adapter, controller: createSaveController(adapter) };
}

beforeEach(() => {
  sessionStorage.clear();
  resetStarterCheck();
  newProject();
});

describe('StarterHint (Req 15.2, 15.3)', () => {
  it('creates and opens a starter project once and shows the hint when no projects exist', async () => {
    const { adapter, controller } = makeAdapter(0);
    render(<StarterHint userId="u1" adapter={adapter} controller={controller} />);
    expect(await screen.findByRole('region', { name: 'Getting started' })).toBeTruthy();
    expect(adapter.create).toHaveBeenCalledTimes(1);
    expect(getState().meta.projectId).toBe('starter-1');
    expect(screen.getByRole('heading', { name: 'How to get started' })).toBeTruthy();
  });

  it('does nothing when projects already exist', async () => {
    const { adapter, controller } = makeAdapter(2);
    render(<StarterHint userId="u1" adapter={adapter} controller={controller} />);
    await waitFor(() => expect(adapter.list).toHaveBeenCalled());
    expect(adapter.create).not.toHaveBeenCalled();
    expect(screen.queryByRole('region', { name: 'Getting started' })).toBeNull();
  });

  it('stays hidden after dismissing, even on remount in the same session', async () => {
    const { adapter, controller } = makeAdapter(0);
    const { unmount } = render(<StarterHint userId="u1" adapter={adapter} controller={controller} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Got it' }));
    expect(screen.queryByRole('region', { name: 'Getting started' })).toBeNull();
    unmount();
    resetStarterCheck();
    render(<StarterHint userId="u1" adapter={adapter} controller={controller} />);
    await waitFor(() => expect(adapter.list).toHaveBeenCalledTimes(2));
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByRole('region', { name: 'Getting started' })).toBeNull();
  });

  it('does not create twice under StrictMode', async () => {
    const { adapter, controller } = makeAdapter(0);
    render(
      <StrictMode>
        <StarterHint userId="u1" adapter={adapter} controller={controller} />
      </StrictMode>,
    );
    await screen.findByRole('region', { name: 'Getting started' });
    expect(adapter.list).toHaveBeenCalledTimes(1);
    expect(adapter.create).toHaveBeenCalledTimes(1);
  });

  it('creates nothing and shows the usual message when the list call fails', async () => {
    const { adapter, controller } = makeAdapter(0, new NetworkError());
    render(<StarterHint userId="u1" adapter={adapter} controller={controller} />);
    await waitFor(() => expect(controller.getSnapshot().message).toMatch(/something went wrong|unavailable/i));
    expect(adapter.create).not.toHaveBeenCalled();
    expect(screen.queryByRole('region', { name: 'Getting started' })).toBeNull();
  });

  it('step 3 names the "Ask the co-producer" button', () => {
    expect(HINT_STEPS[2]).toContain('Ask the co-producer');
  });
});
