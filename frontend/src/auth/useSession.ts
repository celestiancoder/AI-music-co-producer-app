// Session hook: restores the session on reload and follows sign-in/sign-out (Req 21.4, 21.6, 17.11).
import { useEffect, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { getSupabase } from './supabaseClient';

export type SessionStatus = 'loading' | 'ready' | 'unavailable';

export interface SessionState {
  session: Session | null;
  status: SessionStatus;
  isAnonymous: boolean;
}

/** How long we wait for Supabase before saying it is unavailable (Req 17.11: within 5 seconds). */
export const SUPABASE_TIMEOUT_MS = 5000;

export function useSession(): SessionState {
  const [session, setSession] = useState<Session | null>(null);
  const [status, setStatus] = useState<SessionStatus>('loading');

  useEffect(() => {
    const supabase = getSupabase();
    let active = true;

    const { data } = supabase.auth.onAuthStateChange((_event, next) => {
      if (!active) return;
      setSession(next);
      setStatus('ready');
    });

    const timer = setTimeout(() => {
      if (active) setStatus((s) => (s === 'loading' ? 'unavailable' : s));
    }, SUPABASE_TIMEOUT_MS);

    supabase.auth
      .getSession()
      .then(({ data: result }) => {
        if (!active) return;
        setSession(result.session);
        setStatus('ready');
      })
      .catch(() => {
        if (active) setStatus('unavailable');
      })
      .finally(() => clearTimeout(timer));

    return () => {
      active = false;
      clearTimeout(timer);
      data.subscription.unsubscribe();
    };
  }, []);

  return { session, status, isAnonymous: session?.user?.is_anonymous === true };
}
