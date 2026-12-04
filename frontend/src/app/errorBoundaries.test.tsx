import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetSupabaseClientForTests } from '../auth/supabaseClient';
import { UNAVAILABLE_MESSAGE } from '../auth/authMessages';
import { SUPABASE_TIMEOUT_MS } from '../auth/useSession';
import { getState } from '../store/projectStore';
import { App } from './App';
import { AUDIO_ERROR_MESSAGE, AudioErrorBoundary } from './AudioErrorBoundary';

// Req 15.5, 17.6, 17.10, 17.11. Supabase is mocked: no network, no real project.
const auth = vi.hoisted(() => ({
  getSession: vi.fn(),
  onAuthStateChange: vi.fn(),
  signInWithPassword: vi.fn(),
  signUp: vi.fn(),
  signInAnonymously: vi.fn(),
  signOut: vi.fn(),
  resetPasswordForEmail: vi.fn(),
}));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ auth }) }));

beforeEach(() => {
  vi.stubEnv('VITE_SUPABASE_URL', 'https://example.supabase.co');
  vi.stubEnv('VITE_SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_test');
  resetSupabaseClientForTests();
  Object.values(auth).forEach((f) => f.mockReset());
  auth.onAuthStateChange.mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('AudioErrorBoundary (Req 15.5)', () => {
  it('shows a fallback for a throwing child, keeps the rest of the app and the project unchanged', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const before = getState().doc;
    let explode = true;
    function Bomb() {
      if (explode) throw new Error('audio boom');
      return <p>sound ok</p>;
    }
    render(
      <>
        <button type="button">Add note</button>
        <AudioErrorBoundary>
          <Bomb />
        </AudioErrorBoundary>
      </>,
    );
    expect(screen.getByRole('alert')).toHaveTextContent(AUDIO_ERROR_MESSAGE);
    expect(screen.getByRole('button', { name: 'Add note' })).toBeInTheDocument();
    expect(getState().doc).toBe(before);
    explode = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try sound again' }));
    expect(screen.getByText('sound ok')).toBeInTheDocument();
  });
});

describe('Supabase unreachable (Req 17.11)', () => {
  it('says sign-in is unavailable within 5 seconds when Supabase never answers', async () => {
    vi.useFakeTimers();
    auth.getSession.mockReturnValue(new Promise(() => undefined));
    render(<App />);
    expect(screen.getByRole('status')).toHaveTextContent('Loading');
    await act(() => vi.advanceTimersByTimeAsync(SUPABASE_TIMEOUT_MS - 1));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(screen.getByRole('alert')).toHaveTextContent(UNAVAILABLE_MESSAGE);
  });

  it('says sign-in is unavailable within 5 seconds when a sign-in call hangs', async () => {
    auth.getSession.mockResolvedValue({ data: { session: null } });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Try as guest' }));
    vi.useFakeTimers();
    auth.signInAnonymously.mockReturnValue(new Promise(() => undefined));
    fireEvent.click(screen.getByRole('button', { name: 'Try as guest' }));
    await act(() => vi.advanceTimersByTimeAsync(SUPABASE_TIMEOUT_MS));
    expect(screen.getByRole('alert')).toHaveTextContent('unavailable');
  });
});

describe('Privacy notice (Req 17.10)', () => {
  it('is reachable from the sign-in screen', async () => {
    auth.getSession.mockResolvedValue({ data: { session: null } });
    render(<App />);
    expect(await screen.findByText('Privacy notice')).toBeInTheDocument();
    expect(screen.getByText(/Supabase stores your email address/)).toBeInTheDocument();
  });

  it('is reachable from the signed-in settings area', async () => {
    auth.getSession.mockResolvedValue({
      data: { session: { access_token: 't', user: { id: 'u1', is_anonymous: false } } },
    });
    render(<App />);
    // Task 39.7: the privacy notice and Sign out now live in the profile menu.
    fireEvent.click(await screen.findByRole('button', { name: 'Account menu' }));
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeInTheDocument();
    // The home page footer also has a Privacy notice, so look inside the profile menu only.
    const panel = screen.getByRole('button', { name: 'Sign out' }).closest<HTMLElement>('.profile-panel');
    expect(panel).not.toBeNull();
    expect(within(panel!).getByText('Privacy notice')).toBeInTheDocument();
  });
});
