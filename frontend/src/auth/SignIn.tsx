// Sign-in screen: email+password sign-up and sign-in, password reset, and "Try as guest"
// (Req 21.1, 21.2, 21.3, 21.5, 21.15, 17.10).
import { useState, type FormEvent } from 'react';
import { runAuth } from './authMessages';
import { PrivacyNotice } from './PrivacyNotice';
import { getSupabase } from './supabaseClient';
import { SupportedBrowsersNote } from '../ui/BrowserNotes';

type Mode = 'sign-in' | 'sign-up' | 'reset';

const TITLES: Record<Mode, string> = {
  'sign-in': 'Sign in',
  'sign-up': 'Create account',
  reset: 'Reset password',
};

export function SignIn({ unavailableNotice }: { unavailableNotice?: string }) {
  const [mode, setMode] = useState<Mode>('sign-in');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function switchMode(next: Mode) {
    setMode(next);
    setError(null);
    setInfo(null);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setInfo(null);
    if (email.trim() === '') return setError('Enter your email address.');
    if (mode !== 'reset' && password === '') return setError('Enter your password.');

    setBusy(true);
    const auth = getSupabase().auth;
    let message: string | null;
    if (mode === 'sign-in') {
      message = await runAuth(() => auth.signInWithPassword({ email: email.trim(), password }));
    } else if (mode === 'sign-up') {
      message = await runAuth(async () => {
        const { data, error: err } = await auth.signUp({ email: email.trim(), password });
        // No session means the project requires email confirmation first.
        if (!err && !data.session) {
          setInfo('Account created. Check your email for a confirmation link, then sign in.');
        }
        return { error: err };
      });
    } else {
      message = await runAuth(() =>
        auth.resetPasswordForEmail(email.trim(), { redirectTo: window.location.origin }),
      );
      if (message === null) setInfo('If that email has an account, a reset link is on its way.');
    }
    setBusy(false);
    if (message) setError(message);
  }

  async function tryGuest() {
    setError(null);
    setInfo(null);
    setBusy(true);
    const message = await runAuth(() => getSupabase().auth.signInAnonymously());
    setBusy(false);
    if (message) setError(message);
  }

  return (
    <main className="auth-screen">
      <h1>AI Music Co-Producer</h1>
      <h2>{TITLES[mode]}</h2>
      {unavailableNotice && <p role="alert">{unavailableNotice}</p>}
      <form onSubmit={(e) => void submit(e)} noValidate>
        <label>
          Email
          <input
            type="email"
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </label>
        {mode !== 'reset' && (
          <label>
            Password
            <input
              type="password"
              autoComplete={mode === 'sign-up' ? 'new-password' : 'current-password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
        )}
        <button type="submit" disabled={busy}>
          {mode === 'reset' ? 'Send reset link' : TITLES[mode]}
        </button>
      </form>
      {error && <p role="alert">{error}</p>}
      {info && <p role="status">{info}</p>}
      <p>
        {mode !== 'sign-in' && (
          <button type="button" onClick={() => switchMode('sign-in')}>
            Back to sign in
          </button>
        )}
        {mode !== 'sign-up' && (
          <button type="button" onClick={() => switchMode('sign-up')}>
            Create an account
          </button>
        )}
        {mode !== 'reset' && (
          <button type="button" onClick={() => switchMode('reset')}>
            Forgot password?
          </button>
        )}
      </p>
      <hr />
      <button type="button" disabled={busy} onClick={() => void tryGuest()}>
        Try as guest
      </button>
      <PrivacyNotice />
      <SupportedBrowsersNote />
    </main>
  );
}
