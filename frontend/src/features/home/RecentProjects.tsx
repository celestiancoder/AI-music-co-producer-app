// "Continue where you left off": the newest saved projects as cards. Reads the list through the storage
// adapter and hands the click to the shell, which asks about unsaved changes and opens the project.
import { useEffect, useState } from 'react';
import type { ProjectSummary, StorageAdapter } from '../../api/storageAdapter';
import { AuthExpiredError } from '../../api/client';
import { readRecentCache, writeRecentCache } from '../../api/recentProjectsCache';
import { LoadingStatus, SkeletonRows } from '../../ui/Feedback';

export const RECENT_COUNT = 6;
export const RECENT_HEADING = 'Continue where you left off';
export const RECENT_LOADING_MESSAGE = 'Loading your recent projects...';
export const RECENT_WAKING_MESSAGE = 'Still loading... the server is waking up.';
/** Read-only home list may wait longer than the 2 s save limit; the first call after a cold start is slow. */
export const RECENT_LIST_TIMEOUT_MS = 8000;
/** Waits before the 2 automatic retries. */
export const RECENT_RETRY_DELAYS_MS = [1500, 3000] as const;
export const RECENT_ERROR_MESSAGE = 'Your recent projects could not be loaded.';

type State =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ready'; items: ProjectSummary[] };

function formatChanged(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

interface Props {
  adapter: StorageAdapter;
  /** Keys the saved list so users on a shared browser never see each other's projects. */
  userId: string;
  onOpenProject: (id: string) => void;
  /** Id of the project being opened right now, or null. */
  openingId: string | null;
  /** Plain-language message when the last open failed. */
  notice: string | null;
}

export function RecentProjects({ adapter, userId, onOpenProject, openingId, notice }: Props) {
  const [state, setState] = useState<State>(() => {
    const cached = readRecentCache(userId);
    return cached ? { status: 'ready', items: cached } : { status: 'loading' };
  });
  const [attempt, setAttempt] = useState(0);
  const [waking, setWaking] = useState(false);
  const [showingSaved, setShowingSaved] = useState(false);

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cached = readRecentCache(userId);
    const load = (tryIndex: number) => {
      adapter
        .list(1, RECENT_COUNT, { timeoutMs: RECENT_LIST_TIMEOUT_MS })
        .then((page) => {
          if (!active) return;
          const items = [...page.items]
            .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
            .slice(0, RECENT_COUNT);
          writeRecentCache(userId, items);
          setShowingSaved(false);
          setState({ status: 'ready', items });
        })
        .catch((e: unknown) => {
          if (!active) return;
          if (cached && !(e instanceof AuthExpiredError)) {
            // Background refresh failed: keep the saved cards.
            setShowingSaved(true);
            return;
          }
          const delay = RECENT_RETRY_DELAYS_MS[tryIndex];
          if (delay === undefined || e instanceof AuthExpiredError) {
            setState({ status: 'error' });
            return;
          }
          setWaking(true);
          timer = setTimeout(() => load(tryIndex + 1), delay);
        });
    };
    load(0);
    return () => {
      active = false;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [adapter, attempt, userId]);

  const retry = () => {
    setWaking(false);
    setState({ status: 'loading' });
    setAttempt((n) => n + 1);
  };

  return (
    <section className="home-section" aria-labelledby="recent-heading">
      <h2 id="recent-heading">{RECENT_HEADING}</h2>
      {state.status === 'loading' && (
        <>
          <LoadingStatus>{waking ? RECENT_WAKING_MESSAGE : RECENT_LOADING_MESSAGE}</LoadingStatus>
          <SkeletonRows count={3} />
        </>
      )}
      {state.status === 'error' && (
        <p role="alert" className="notice notice-error">
          <span>{RECENT_ERROR_MESSAGE}</span>
          <button type="button" className="glow-btn" onClick={retry}>
            Retry
          </button>
        </p>
      )}
      {notice && (
        <p role="alert" className="notice notice-error">
          {notice}
        </p>
      )}
      {state.status === 'ready' && showingSaved && <p className="muted">Showing saved list</p>}
      {state.status === 'ready' && state.items.length === 0 && (
        <div className="empty-state">
          <p className="empty-state-title">No projects yet</p>
          <p>Open the studio to start your first song. It is saved when you press Save.</p>
        </div>
      )}
      {state.status === 'ready' && state.items.length > 0 && (
        <ul className="project-cards" aria-busy={openingId !== null}>
          {state.items.map((p) => (
            <li key={p.id}>
              <button
                type="button"
                className="project-card glow-btn"
                aria-label={`Open ${p.name}`}
                disabled={openingId !== null}
                onClick={() => onOpenProject(p.id)}
              >
                <span className="project-card-name">{p.name}</span>
                <span className="project-card-date">
                  {openingId === p.id ? 'Opening...' : `Last changed ${formatChanged(p.updatedAt)}`}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
