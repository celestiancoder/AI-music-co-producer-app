// "Your past choices" view (Req 11.8, 11.9). Lists the current Project's decisions, newest first,
// and clears them after a confirmation. All text is plain text.
import { useState } from 'react';
import type { DecisionRecord } from '../../domain/types';
import { LoadingStatus, SkeletonRows, Spinner } from '../../ui/Feedback';
import { Modal } from '../../ui/Modal';
import { OUTCOME_WORDS, featureWords } from './decisionWords';

export { featureWords };

export const LOADING_CHOICES_MESSAGE = 'Loading your past choices...';

interface Props {
  /** The shared loaded list, newest first. Null until loaded. */
  records: DecisionRecord[] | null;
  error: string | null;
  onClear(): Promise<void>;
  /** Loads the list again after a failed load. Without it no Retry button is shown. */
  onRetry?(): void;
}

export function DecisionMemory({ records, error, onClear, onRetry }: Props) {
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [clearing, setClearing] = useState(false);

  const clear = async () => {
    setClearing(true);
    try {
      await onClear();
    } finally {
      setClearing(false);
      setConfirming(false);
    }
  };
  const close = () => {
    setOpen(false);
    setConfirming(false);
  };

  const loading = records === null && error === null;
  const loadFailed = records === null && error !== null;

  return (
    <div className="decision-memory">
      <button type="button" className="btn-block" onClick={() => setOpen(true)} aria-busy={loading}>
        {loading && <Spinner />}
        Your past choices{records ? ` (${records.length})` : ''}
      </button>
      {open && (
        <Modal labelledBy="decision-memory-title" onEscape={close}>
          <h2 id="decision-memory-title">Your past choices</h2>
          {loading && (
            <>
              <LoadingStatus>{LOADING_CHOICES_MESSAGE}</LoadingStatus>
              <SkeletonRows count={3} />
            </>
          )}
          {clearing && <LoadingStatus>Clearing memory...</LoadingStatus>}
          {error && (
            <p role="alert" className="notice notice-error">
              <span>{error}</span>
              {loadFailed && onRetry && (
                <button type="button" onClick={onRetry}>
                  Retry
                </button>
              )}
            </p>
          )}
          {records && <p className="decision-count">{records.length === 1 ? '1 record' : `${records.length} records`}</p>}
          {records && records.length === 0 && (
            <div className="empty-state">
              <p className="empty-state-title">No past choices yet</p>
              <p>When you accept, reject or refine an idea, it shows up here.</p>
            </div>
          )}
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
                <button type="button" className="btn-danger" onClick={() => void clear()} disabled={clearing} autoFocus>
                  Yes, clear memory
                </button>
                <button type="button" onClick={() => setConfirming(false)} disabled={clearing}>
                  Keep memory
                </button>
              </div>
            </div>
          ) : (
            <div className="modal-actions">
              <button
                type="button"
                className="btn-ghost"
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
