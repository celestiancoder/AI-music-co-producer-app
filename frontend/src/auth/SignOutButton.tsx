// Ends the Supabase session and removes the token from the browser (Req 21.4).
import { useState } from 'react';
import { getSupabase } from './supabaseClient';

export function SignOutButton() {
  const [error, setError] = useState<string | null>(null);

  async function onClick() {
    setError(null);
    try {
      const { error: err } = await getSupabase().auth.signOut();
      if (err) setError('Could not sign out. Please try again.');
    } catch {
      setError('Could not sign out. Please try again.');
    }
  }

  return (
    <span className="sign-out">
      <button type="button" onClick={() => void onClick()}>
        Sign out
      </button>
      {error && <span role="alert"> {error}</span>}
    </span>
  );
}
