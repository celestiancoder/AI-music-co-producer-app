// Sign-in screen: email+password sign-up and sign-in, password reset, and "Try as guest"
// (Req 21.1, 21.2, 21.3, 21.5, 21.15, 17.10).
import { useState, type FormEvent } from 'react';
import { runAuth } from './authMessages';
import { PrivacyNotice } from './PrivacyNotice';
import { getSupabase } from './supabaseClient';
import { SupportedBrowsersNote } from '../ui/BrowserNotes';
import { Spinner } from '../ui/Feedback';
import { BRAND_NAME, BRAND_TAGLINE, LoopmateMark } from '../ui/LoopmateLogo';
import './auth.css';

type Mode = 'sign-in' | 'sign-up' | 'reset';

const TITLES: Record<Mode, string> = {
  'sign-in': 'Sign in',
  'sign-up': 'Create account',
  reset: 'Reset password',
};

/** What the screen says while a Supabase call is in flight. */
const BUSY_TEXT: Record<Mode | 'guest', string> = {
  'sign-in': 'Signing you in...',
  'sign-up': 'Creating your account...',
  reset: 'Sending the reset link...',
  guest: 'Starting a guest session...',
};

export function SignIn({ unavailableNotice }: { unavailableNotice?: string }) {
  const [mode, setMode] = useState<Mode>('sign-in');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  // Which call is in flight. Both buttons stay disabled while any call runs.
  const [pending, setPending] = useState<Mode | 'guest' | null>(null);
  const busy = pending !== null;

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

    setPending(mode);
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
    setPending(null);
    if (message) setError(message);
  }

  async function tryGuest() {
    setError(null);
    setInfo(null);
    setPending('guest');
    const message = await runAuth(() => getSupabase().auth.signInAnonymously());
    setPending(null);
    if (message) setError(message);
  }

  return (
    <main className="auth-screen">
      <h1>
        <LoopmateMark size={26} />
        {BRAND_NAME}
      </h1>
      <p className="auth-tagline">{BRAND_TAGLINE}</p>
      <h2>{TITLES[mode]}</h2>
      {unavailableNotice && (
        <p role="alert" className="notice notice-error">
          {unavailableNotice}
        </p>
      )}
      <form onSubmit={(e) => void submit(e)} noValidate aria-busy={busy}>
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
        <button type="submit" className="btn-primary btn-lg btn-block" disabled={busy}>
          {pending !== null && pending !== 'guest' && <Spinner />}
          {mode === 'reset' ? 'Send reset link' : TITLES[mode]}
        </button>
      </form>
      {/* Live line for the in-flight call. Not role="status": that role is kept for the result message below. */}
      <p className="busy-note" aria-live="polite">
        {pending ? BUSY_TEXT[pending] : ''}
      </p>
      {error && (
        <p role="alert" className="notice notice-error">
          {error}
        </p>
      )}
      {info && (
        <p role="status" className="notice">
          {info}
        </p>
      )}
      <p className="auth-links">
        {mode !== 'sign-in' && (
          <button type="button" className="btn-ghost" onClick={() => switchMode('sign-in')}>
            Back to sign in
          </button>
        )}
        {mode !== 'sign-up' && (
          <button type="button" className="btn-ghost" onClick={() => switchMode('sign-up')}>
            Create an account
          </button>
        )}
        {mode !== 'reset' && (
          <button type="button" className="btn-ghost" onClick={() => switchMode('reset')}>
            Forgot password?
          </button>
        )}
      </p>
      <hr />
      <button type="button" className="btn-lg btn-block" disabled={busy} onClick={() => void tryGuest()}>
        {pending === 'guest' && <Spinner />}
        Try as guest
      </button>
      <PrivacyNotice />
      <SupportedBrowsersNote />
    </main>
  );
}
