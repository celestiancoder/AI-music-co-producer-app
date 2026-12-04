import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { vi } from 'vitest';
import { resetSupabaseClientForTests } from '../auth/supabaseClient';
import { App } from './App';

// Req 21.1-21.6, 21.15, 21.17, 17.10. Supabase is mocked: no network, no real project.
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

function type(el: HTMLElement, value: string) {
  fireEvent.change(el, { target: { value } });
}

function sessionFor(isAnonymous: boolean) {
  return { access_token: 't', user: { id: 'u1', is_anonymous: isAnonymous } };
}

beforeEach(() => {
  vi.stubEnv('VITE_SUPABASE_URL', 'https://example.supabase.co');
  vi.stubEnv('VITE_SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_test');
  resetSupabaseClientForTests();
  Object.values(auth).forEach((f) => f.mockReset());
  auth.getSession.mockResolvedValue({ data: { session: null } });
  auth.onAuthStateChange.mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } });
  auth.signInWithPassword.mockResolvedValue({ error: null });
  auth.signUp.mockResolvedValue({ data: { session: null }, error: null });
  auth.signInAnonymously.mockResolvedValue({ error: null });
  auth.signOut.mockResolvedValue({ error: null });
  auth.resetPasswordForEmail.mockResolvedValue({ error: null });
});

afterEach(() => {
  vi.unstubAllEnvs();
  window.location.hash = '';
});

describe('App auth gate', () => {
  it('shows a configuration error instead of crashing when env vars are missing', () => {
    vi.stubEnv('VITE_SUPABASE_URL', '');
    render(<App />);
    expect(screen.getByText('Setup needed')).toBeInTheDocument();
    expect(auth.getSession).not.toHaveBeenCalled();
  });

  it('shows the sign-in screen when there is no session', async () => {
    render(<App />);
    expect(await screen.findByRole('button', { name: 'Try as guest' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Track list' })).not.toBeInTheDocument();
    expect(screen.getByText('Privacy notice')).toBeInTheDocument();
  });

  it('shows the studio and sign-out for a registered user, without the guest banner', async () => {
    // Task 39.7: sign-in now lands on the home page, so go to the studio address. Sign out is in the profile menu.
    window.location.hash = '#/studio';
    auth.getSession.mockResolvedValue({ data: { session: sessionFor(false) } });
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'AI Music Co-Producer' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Account menu' }));
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeInTheDocument();
    expect(screen.queryByText(/tied to this browser/)).not.toBeInTheDocument();
  });

  it('shows the guest banner only for anonymous sessions', async () => {
    auth.getSession.mockResolvedValue({ data: { session: sessionFor(true) } });
    render(<App />);
    expect(await screen.findByText(/tied to this browser and can be lost/)).toBeInTheDocument();
  });

  it('signs out through Supabase', async () => {
    auth.getSession.mockResolvedValue({ data: { session: sessionFor(false) } });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Account menu' }));
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(auth.signOut).toHaveBeenCalledTimes(1);
  });
});

describe('SignIn screen', () => {
  it('"Try as guest" calls signInAnonymously', async () => {
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Try as guest' }));
    expect(auth.signInAnonymously).toHaveBeenCalledTimes(1);
  });

  it('shows plain-language text for rejected credentials and stays signed out', async () => {
    auth.signInWithPassword.mockResolvedValue({
      error: { code: 'invalid_credentials', message: 'Invalid login credentials', status: 400 },
    });
    render(<App />);
    type(await screen.findByLabelText('Email'), 'a@b.co');
    type(screen.getByLabelText('Password'), 'wrong-pass');
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('do not match');
    expect(screen.getByRole('button', { name: 'Try as guest' })).toBeInTheDocument();
  });

  it('asks for an email before calling Supabase', async () => {
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Enter your email');
    expect(auth.signInWithPassword).not.toHaveBeenCalled();
  });

  it('sign-up without a session tells the user to confirm by email', async () => {
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Create an account' }));
    type(screen.getByLabelText('Email'), 'a@b.co');
    type(screen.getByLabelText('Password'), 'longenough1');
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
    await waitFor(() => expect(auth.signUp).toHaveBeenCalledTimes(1));
    expect(await screen.findByRole('status')).toHaveTextContent('Check your email');
  });

  it('password reset calls resetPasswordForEmail', async () => {
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Forgot password?' }));
    type(screen.getByLabelText('Email'), 'a@b.co');
    fireEvent.click(screen.getByRole('button', { name: 'Send reset link' }));
    await waitFor(() => expect(auth.resetPasswordForEmail).toHaveBeenCalledTimes(1));
    expect(auth.resetPasswordForEmail.mock.calls[0]?.[0]).toBe('a@b.co');
  });
});
