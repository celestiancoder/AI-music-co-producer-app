// Sidebar open/closed state, remembered in localStorage. Ctrl+B toggles it.
import { useCallback, useEffect, useState } from 'react';

export const SIDEBAR_STORAGE_KEY = 'loopmate:sidebar';

/** Below this window width the studio starts with the sidebar collapsed, so the studio keeps its room. */
export const STUDIO_WIDE_ENOUGH = 1600;

function readStored(): boolean | null {
  try {
    const value = localStorage.getItem(SIDEBAR_STORAGE_KEY);
    if (value === 'collapsed') return true;
    if (value === 'expanded') return false;
  } catch {
    // Storage blocked: the sidebar still works for this page view.
  }
  return null;
}

function writeStored(collapsed: boolean): void {
  try {
    localStorage.setItem(SIDEBAR_STORAGE_KEY, collapsed ? 'collapsed' : 'expanded');
  } catch {
    // Not remembered. Nothing else to do.
  }
}

/**
 * Returns whether the sidebar is collapsed and a toggle. A choice the user made is remembered and
 * always wins. With no choice yet, the sidebar is open on the home page and collapsed in the studio
 * when the window is narrower than STUDIO_WIDE_ENOUGH.
 */
export function useSidebarState(inStudio: boolean): { collapsed: boolean; toggle: () => void } {
  const [chosen, setChosen] = useState<boolean | null>(readStored);
  const collapsed = chosen ?? (inStudio && window.innerWidth < STUDIO_WIDE_ENOUGH);

  const toggle = useCallback(() => {
    const next = !collapsed;
    writeStored(next);
    setChosen(next);
  }, [collapsed]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        toggle();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [toggle]);

  return { collapsed, toggle };
}
