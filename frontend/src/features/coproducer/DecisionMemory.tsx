// "Your past choices" view (Req 11.8, 11.9). Lists the current Project's decisions, newest first,
// and clears them after a confirmation. All text is plain text.
import { useState } from 'react';
import type { DecisionRecord } from '../../domain/types';
import { Modal } from '../../ui/Modal';
import { OUTCOME_WORDS, featureWords } from './decisionWords';

export { featureWords };

interface Props {
  /** The shared loaded list, newest first. Null until loaded. */
  records: DecisionRecord[] | null;
  error: string | null;
  onClear(): Promise<void>;
}

export function DecisionMemory({ records, error, onClear }: Props) {
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);

  const clear = async () => {
    await onClear();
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
