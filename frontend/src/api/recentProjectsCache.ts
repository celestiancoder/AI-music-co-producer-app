// Small localStorage cache for the home page "Continue where you left off" list.
// Keyed per user so a shared browser never shows one user's list to another. Holds summaries only
// (id, name, revision, updatedAt), never documents. All storage access is guarded: private mode or
// corrupted data simply means "no cache".
import type { ProjectSummary } from './storageAdapter';

export const RECENT_CACHE_TTL_MS = 60 * 60 * 1000;
const PREFIX = 'loopmate:recent:';

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

function isSummary(v: unknown): v is ProjectSummary {
  if (typeof v !== 'object' || v === null) return false;
  const o = v as Record<string, unknown>;
  return (
    typeof o.id === 'string' &&
    typeof o.name === 'string' &&
    typeof o.revision === 'number' &&
    typeof o.updatedAt === 'string'
  );
}

/** The cached list, or null when missing, expired, or unreadable. */
export function readRecentCache(userId: string, now: number = Date.now()): ProjectSummary[] | null {
  try {
    const raw = storage()?.getItem(PREFIX + userId);
    if (!raw) return null;
    const data: unknown = JSON.parse(raw);
    if (typeof data !== 'object' || data === null) return null;
    const { savedAt, items } = data as { savedAt?: unknown; items?: unknown };
    if (typeof savedAt !== 'number' || !Array.isArray(items)) return null;
    const age = now - savedAt;
    if (age < 0 || age >= RECENT_CACHE_TTL_MS) return null;
    if (!items.every(isSummary)) return null;
    return items.map((p) => ({ id: p.id, name: p.name, revision: p.revision, updatedAt: p.updatedAt }));
  } catch {
    return null;
  }
}

export function writeRecentCache(userId: string, items: ProjectSummary[], now: number = Date.now()): void {
  try {
    const slim = items.map((p) => ({ id: p.id, name: p.name, revision: p.revision, updatedAt: p.updatedAt }));
    storage()?.setItem(PREFIX + userId, JSON.stringify({ savedAt: now, items: slim }));
  } catch {
    // Quota or private mode: caching is optional.
  }
}

export function clearRecentCache(userId: string): void {
  try {
    storage()?.removeItem(PREFIX + userId);
  } catch {
    // ignore
  }
}

/** Clears every user's entry. Used after any project change and on sign-out. */
export function clearAllRecentCaches(): void {
  try {
    const s = storage();
    if (!s) return;
    const keys: string[] = [];
    for (let i = 0; i < s.length; i++) {
      const k = s.key(i);
      if (k && k.startsWith(PREFIX)) keys.push(k);
    }
    keys.forEach((k) => s.removeItem(k));
  } catch {
    // ignore
  }
}
