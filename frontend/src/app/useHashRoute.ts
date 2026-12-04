// Two views, no router library: the part of the URL after # picks the view.
// "#/" (or nothing) is the home page and "#/studio" is the studio. Back and forward work because
// the browser keeps each hash in its history.
import { useCallback, useSyncExternalStore } from 'react';

export type View = 'home' | 'studio';

export const VIEW_HASH: Record<View, string> = { home: '#/', studio: '#/studio' };

/** Reads a view from a hash string. Anything unknown is the home page. */
export function parseView(hash: string): View {
  const path = hash.replace(/^#/, '').replace(/\/+$/, '');
  return path === '/studio' ? 'studio' : 'home';
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener('hashchange', onChange);
  return () => window.removeEventListener('hashchange', onChange);
}

export function useHashRoute(): { view: View; navigate: (view: View) => void } {
  const view = useSyncExternalStore(
    subscribe,
    () => parseView(window.location.hash),
    () => 'home' as View,
  );
  const navigate = useCallback((next: View) => {
    if (parseView(window.location.hash) !== next || window.location.hash !== VIEW_HASH[next]) {
      window.location.hash = VIEW_HASH[next];
    }
  }, []);
  return { view, navigate };
}
