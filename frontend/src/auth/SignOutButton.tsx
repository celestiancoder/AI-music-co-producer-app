// Ends the Supabase session and removes the token from the browser (Req 21.4).
import { useState } from 'react';
import { clearAllRecentCaches } from '../api/recentProjectsCache';
import { Spinner } from '../ui/Feedback';
import { getSupabase } from './supabaseClient';

export function SignOutButton() {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onClick() {
    setError(null);
    setBusy(true);
    clearAllRecentCaches();
    try {
      const { error: err } = await getSupabase().auth.signOut();
      if (err) setError('Could not sign out. Please try again.');
    } catch {
      setError('Could not sign out. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="sign-out">
      <button type="button" className="btn-ghost" onClick={() => void onClick()} disabled={busy} aria-busy={busy}>
        {busy && <Spinner />}
        Sign out
      </button>
      {error && (
        <span role="alert" className="sign-out-error">
          {' '}
          {error}
        </span>
      )}
    </span>
  );
}
