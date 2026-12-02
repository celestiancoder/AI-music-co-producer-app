// "Your past choices" view (Req 11.8, 11.9). Lists the current Project's decisions, newest first,
// and clears them after a confirmation. All text is plain text.
import { useEffect, useState } from 'react';
import { clearDecisions, listDecisions } from '../../api/decisionsClient';
import type { DecisionRecord, Outcome, PatternFeatures } from '../../domain/types';
import { Modal } from '../../ui/Modal';

interface Props {
  projectId: string;
  /** Changes after each accept or reject so the list reloads. */
  refreshKey: number;
}

const OUTCOME_WORDS: Record<Outcome, string> = {
  accepted: 'You accepted',
  rejected: 'You rejected',
  refined: 'You asked to refine',
  modified: 'You edited',
};

/** Plain words for the notable features of a pattern. */
export function featureWords(f: PatternFeatures): string[] {
  const words: string[] = [];
  if (f.density === 'high') words.push('busy');
  if (f.density === 'low') words.push('sparse');
  if (f.span === 'wide') words.push('wide range');
  if (f.span === 'narrow') words.push('narrow range');
  if (f.register === 'low') words.push('low notes');
  if (f.register === 'high') words.push('high notes');
  if (f.rhythm === 'syncopated') words.push('syncopated');
  if (f.rhythm === 'sustained') words.push('long notes');
  if (f.rhythm === 'four_on_floor') words.push('four on the floor');
  return words;
}

export function DecisionMemory({ projectId, refreshKey }: Props) {
  const [records, setRecords] = useState<DecisionRecord[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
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
  }, [projectId, refreshKey]);

  const clear = async () => {
    try {
      await clearDecisions(projectId);
      setRecords([]);
      setError(null);
    } catch {
      setError('Memory could not be cleared. Please try again.');
    }
    setConfirming(false);
  };

  const close = () => {
    setOpen(false);
    setConfirming(false);
  };

  return (
    <div className="decision-memory">
      <button type="button" onClick={() => setOpen(true)}>
        Your past choices{records ? ` (${records.length})` : ''}
      </button>
      {open && (
        <Modal labelledBy="decision-memory-title" onEscape={close}>
          <h2 id="decision-memory-title">Your past choices</h2>
          {error && <p role="alert">{error}</p>}
          {records && <p>{records.length === 1 ? '1 record' : `${records.length} records`}</p>}
          {records && records.length > 0 && (
            <ul className="decision-list" aria-label="Past choices">
              {records.map((r) => {
                const words = featureWords(r.features);
                return (
                  <li key={r.id}>
                    {OUTCOME_WORDS[r.outcome]} a {r.layer} idea
                    {words.length > 0 ? ` (${words.join(', ')})` : ''}, {new Date(r.createdAt).toLocaleString()}
                  </li>
                );
              })}
            </ul>
          )}
          {confirming ? (
            <div role="group" aria-label="Confirm clear memory">
              <p>Clear all past choices for this project? The co-producer will forget them.</p>
              <div className="modal-actions">
                <button type="button" onClick={() => void clear()} autoFocus>
                  Yes, clear memory
                </button>
                <button type="button" onClick={() => setConfirming(false)}>
                  Keep memory
                </button>
              </div>
            </div>
          ) : (
            <div className="modal-actions">
              <button
                type="button"
                onClick={() => setConfirming(true)}
                disabled={!records || records.length === 0}
              >
                Clear memory
              </button>
              <button type="button" onClick={close} autoFocus>
                Close
              </button>
            </div>
          )}
        </Modal>
      )}
    </div>
  );
}
