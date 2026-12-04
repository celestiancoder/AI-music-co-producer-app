// Task 39.3: the "Your projects" modal shows loading, empty and error-with-Retry states while it
// waits on the network (Req 15.5, 12.4). The adapter is a mock: no network.
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NetworkError, type Page, type ProjectSummary, type StorageAdapter } from '../../api/storageAdapter';
import { newProject } from '../../store/actions';
import { EMPTY_PROJECTS_TITLE, LOADING_PROJECTS_MESSAGE, ProjectList } from './ProjectList';
import { createSaveController, describeError } from './saveController';

/** A promise the test resolves or rejects by hand. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const page = (items: ProjectSummary[]): Page<ProjectSummary> => ({ items, total: items.length, page: 1, pageSize: 20 });
const songA: ProjectSummary = { id: 'p1', name: 'Song A', revision: 1, updatedAt: '2025-01-01T00:00:00Z' };

function setup(list: StorageAdapter['list']) {
  const adapter: StorageAdapter = {
    list: vi.fn(list),
    get: vi.fn(),
    create: vi.fn(),
    save: vi.fn(),
    rename: vi.fn(),
    duplicate: vi.fn(),
    remove: vi.fn(),
  };
  render(<ProjectList adapter={adapter} controller={createSaveController(adapter)} onClose={vi.fn()} />);
  return adapter;
}

const dialog = () => screen.getByRole('dialog', { name: 'Your projects' });

beforeEach(() => {
  act(() => {
    newProject();
  });
});

describe('ProjectList loading states (task 39.3)', () => {
  it('shows a live loading status at once, then the list replaces it', async () => {
    const pending = deferred<Page<ProjectSummary>>();
    setup(() => pending.promise);

    const status = within(dialog()).getByRole('status');
    expect(status).toHaveTextContent(LOADING_PROJECTS_MESSAGE);
    expect(status).toHaveAttribute('aria-live', 'polite');
    expect(screen.queryByRole('button', { name: 'Open Song A' })).toBeNull();

    await act(async () => pending.resolve(page([songA])));

    expect(screen.getByRole('button', { name: 'Open Song A' })).toBeInTheDocument();
    expect(within(dialog()).queryByRole('status')).toBeNull();
    expect(screen.queryByText(EMPTY_PROJECTS_TITLE)).toBeNull();
  });

  it('shows the empty state when the user has no projects', async () => {
    setup(async () => page([]));
    expect(await screen.findByText(EMPTY_PROJECTS_TITLE)).toBeInTheDocument();
    expect(screen.getByText('You have no saved projects yet.')).toBeInTheDocument();
    expect(within(dialog()).queryByRole('status')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows a plain error with Retry, and Retry loads the list again', async () => {
    const second = deferred<Page<ProjectSummary>>();
    const list = vi
      .fn<StorageAdapter['list']>()
      .mockRejectedValueOnce(new NetworkError())
      .mockReturnValueOnce(second.promise);
    const adapter = setup(list);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(describeError(new NetworkError()));
    expect(screen.queryByText(EMPTY_PROJECTS_TITLE)).toBeNull();

    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(adapter.list).toHaveBeenCalledTimes(2);
    expect(within(dialog()).getByRole('status')).toHaveTextContent(LOADING_PROJECTS_MESSAGE);
    expect(screen.queryByRole('alert')).toBeNull();

    await act(async () => second.resolve(page([songA])));
    expect(screen.getByRole('button', { name: 'Open Song A' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says which project is opening and blocks other actions until it is done', async () => {
    const adapter = setup(async () => page([songA]));
    const opening = deferred<never>();
    vi.mocked(adapter.get).mockReturnValue(opening.promise);

    fireEvent.click(await screen.findByRole('button', { name: 'Open Song A' }));
    expect(within(dialog()).getByRole('status')).toHaveTextContent('Opening "Song A"...');
    expect(screen.getByRole('button', { name: 'Delete Song A' })).toBeDisabled();

    await act(async () => opening.reject(new NetworkError()));
    expect(within(dialog()).queryByRole('status')).toBeNull();
    expect(screen.getByRole('button', { name: 'Delete Song A' })).toBeEnabled();
  });
});
