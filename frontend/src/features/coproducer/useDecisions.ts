// One loaded list of the project's decisions, shared by the memory view and the card citations.
import { useCallback, useEffect, useState } from 'react';
import { clearDecisions, listDecisions } from '../../api/decisionsClient';
import type { DecisionRecord } from '../../domain/types';

export interface DecisionsState {
  /** Newest first, or null until the first load finishes. */
  records: DecisionRecord[] | null;
  error: string | null;
  clear(): Promise<void>;
  /** Loads the list again, for example after a failed load. */
  reload(): void;
}

/** Loads on mount and whenever `projectId` or `refreshKey` changes. */
export function useDecisions(projectId: string | null, refreshKey: number): DecisionsState {
  const [records, setRecords] = useState<DecisionRecord[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (projectId === null) return;
    let cancelled = false;
    listDecisions(projectId).then(
      (list) => {
        if (cancelled) return;
        setRecords([...list].sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
        setError(null);
      },
      () => {
        if (!cancelled) setError('Your past choices could not be loaded.');
      },
    );
    return () => {
      cancelled = true;
    };
  }, [projectId, refreshKey, attempt]);

  const clear = useCallback(async () => {
    if (projectId === null) return;
    try {
      await clearDecisions(projectId);
      setRecords([]);
      setError(null);
    } catch {
      setError('Memory could not be cleared. Please try again.');
    }
  }, [projectId]);

  const reload = useCallback(() => {
    setError(null);
    setAttempt((a) => a + 1);
  }, []);

  return { records, error, clear, reload };
}
