// Runs an action that would replace the open project. With unsaved changes it first asks, in the
// same words as the Projects list and the demo button.
import { useState, type ReactNode } from 'react';
import { isDirty } from '../store/projectStore';
import { Modal } from '../ui/Modal';

interface Pending {
  question: string;
  confirmLabel: string;
  run: () => void;
}

export function useDiscardGuard(): {
  /** Runs `run` now, or after the user confirms when there are unsaved changes. */
  guard: (question: string, confirmLabel: string, run: () => void) => void;
  dialog: ReactNode;
} {
  const [pending, setPending] = useState<Pending | null>(null);

  const guard = (question: string, confirmLabel: string, run: () => void) => {
    if (isDirty()) setPending({ question, confirmLabel, run });
    else run();
  };

  const dialog = pending ? (
    <Modal role="alertdialog" label="Please confirm" onEscape={() => setPending(null)}>
      <p>{pending.question}</p>
      <div className="modal-actions">
        <button type="button" onClick={() => setPending(null)} autoFocus>
          Keep it
        </button>
        <button
          type="button"
          className="btn-danger"
          onClick={() => {
            const run = pending.run;
            setPending(null);
            run();
          }}
        >
          {pending.confirmLabel}
        </button>
      </div>
    </Modal>
  ) : null;

  return { guard, dialog };
}
