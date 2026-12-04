import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectSummary, StorageAdapter } from '../api/storageAdapter';
import type { ProjectDocument, StoredProject } from '../domain/types';
import { createSaveController } from '../features/projects/saveController';
import { newProject } from '../store/actions';
import { createDefaultDocument, getState } from '../store/projectStore';
import { AppShell } from './AppShell';
import { SIDEBAR_STORAGE_KEY } from './useSidebarState';

// Task 39.7 (Req 15.1, 15.2, 15.5): app shell and home page. No Supabase and no network:
// the shell gets a mocked storage adapter.
const summaries: ProjectSummary[] = [
  { id: 'p-old', name: 'Older beat', revision: 1, updatedAt: '2025-01-01T10:00:00Z' },
  { id: 'p-new', name: 'Night drive', revision: 2, updatedAt: '2025-03-01T10:00:00Z' },
];

function stored(s: ProjectSummary): StoredProject {
  return {
    id: s.id,
    name: s.name,
    revision: s.revision,
    createdAt: s.updatedAt,
    updatedAt: s.updatedAt,
    document: createDefaultDocument() as ProjectDocument,
  };
}

function makeStorage(items: ProjectSummary[] = summaries, listError?: Error) {
  const adapter: StorageAdapter = {
    list: listError
      ? vi.fn().mockRejectedValue(listError)
      : vi.fn().mockResolvedValue({ items, total: Math.max(items.length, 2), page: 1, pageSize: 6 }),
    get: vi.fn().mockImplementation((id: string) => {
      const found = items.find((p) => p.id === id);
      return found ? Promise.resolve(stored(found)) : Promise.reject(new Error('missing'));
    }),
    create: vi.fn(),
    save: vi.fn(),
    rename: vi.fn(),
    duplicate: vi.fn(),
    remove: vi.fn(),
  };
  return { adapter, controller: createSaveController(adapter) };
}

function renderShell(opts: { isAnonymous?: boolean; storage?: ReturnType<typeof makeStorage> } = {}) {
  const storage = opts.storage ?? makeStorage();
  render(<AppShell userId="u1" email="jane.doe@example.com" isAnonymous={opts.isAnonymous ?? false} storage={storage} />);
  return storage;
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  window.location.hash = '';
  newProject();
});
afterEach(() => {
  window.location.hash = '';
});

describe('home page after sign-in', () => {
  it('shows the Loopmate brand, the hero and the main navigation', () => {
    renderShell();
    expect(screen.getAllByText('Loopmate').length).toBeGreaterThan(0);
    expect(screen.getByRole('heading', { level: 1, name: 'Make your first loop in minutes' })).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Main' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Home' })).toHaveAttribute('aria-current', 'page');
  });

  it('"Open studio" switches to the studio, and the address follows', async () => {
    renderShell();
    fireEvent.click(within(screen.getByRole('main')).getByRole('button', { name: 'Open studio' }));
    expect(await screen.findByRole('button', { name: 'Play' })).toBeInTheDocument();
    expect(window.location.hash).toBe('#/studio');
    expect(screen.getByRole('link', { name: 'Studio' })).toHaveAttribute('aria-current', 'page');
  });

  it('goes straight to the studio when the address is #/studio', async () => {
    window.location.hash = '#/studio';
    renderShell();
    expect(await screen.findByRole('button', { name: 'Play' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New song' })).toBeInTheDocument();
  });

  it('lists the newest projects as cards and opens one in the studio', async () => {
    const storage = renderShell();
    const cards = await screen.findAllByRole('button', { name: /^Open (Night drive|Older beat)$/ });
    expect(cards.map((c) => c.getAttribute('aria-label'))).toEqual(['Open Night drive', 'Open Older beat']);
    fireEvent.click(cards[0] as HTMLElement);
    expect(await screen.findByRole('button', { name: 'Play' })).toBeInTheDocument();
    expect(storage.adapter.get).toHaveBeenCalledWith('p-new');
    await waitFor(() => expect(getState().meta.name).toBe('Night drive'));
  });

  it('says so, with a Retry button, when the recent projects cannot be loaded', async () => {
    renderShell({ storage: makeStorage([], new Error('down')) });
    // The list is retried twice (1.5 s, then 3 s) before the error shows.
    expect(await screen.findByText('Your recent projects could not be loaded.', undefined, { timeout: 7000 })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  }, 10000);
});

describe('navbar logo', () => {
  it('"Loopmate home" goes from the studio to the home hero', async () => {
    window.location.hash = '#/studio';
    renderShell();
    expect(await screen.findByRole('button', { name: 'Play' })).toBeInTheDocument();
    const home = screen.getByRole('link', { name: 'Loopmate home' });
    expect(home).toHaveAttribute('href', '#/');
    fireEvent.click(home);
    expect(await screen.findByRole('heading', { level: 1, name: 'Make your first loop in minutes' })).toBeInTheDocument();
    expect(window.location.hash).toBe('#/');
  });
});

describe('sidebar', () => {
  it('collapses and expands with the toggle button and Ctrl+B, and remembers the choice', () => {
    renderShell();
    const toggle = screen.getByRole('button', { name: 'Toggle sidebar' });
    expect(toggle).toHaveAttribute('aria-expanded', 'true');

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(localStorage.getItem(SIDEBAR_STORAGE_KEY)).toBe('collapsed');
    // Collapsed items keep their name and gain a tooltip.
    expect(screen.getByRole('link', { name: 'Home' })).toHaveAttribute('title', 'Home');

    fireEvent.keyDown(window, { key: 'b', ctrlKey: true });
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(localStorage.getItem(SIDEBAR_STORAGE_KEY)).toBe('expanded');
  });

  it('starts collapsed when the user left it collapsed', () => {
    localStorage.setItem(SIDEBAR_STORAGE_KEY, 'collapsed');
    renderShell();
    expect(screen.getByRole('button', { name: 'Toggle sidebar' })).toHaveAttribute('aria-expanded', 'false');
  });
});

describe('profile menu', () => {
  it('shows "Guest" and Sign out for an anonymous session, and Escape returns focus to the button', () => {
    renderShell({ isAnonymous: true });
    const trigger = screen.getByRole('button', { name: 'Account menu' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    const panel = screen.getByRole('group', { name: 'Account' });
    expect(within(panel).getByText('Guest')).toBeInTheDocument();
    expect(within(panel).getByText('Privacy notice')).toBeInTheDocument();
    expect(within(panel).getByRole('button', { name: 'Sign out' })).toBeInTheDocument();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('group', { name: 'Account' })).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('shows the email for a registered user', () => {
    renderShell({ isAnonymous: false });
    fireEvent.click(screen.getByRole('button', { name: 'Account menu' }));
    expect(screen.getByText('jane.doe@example.com')).toBeInTheDocument();
    expect(screen.getByText('Account type: Registered')).toBeInTheDocument();
  });
});
