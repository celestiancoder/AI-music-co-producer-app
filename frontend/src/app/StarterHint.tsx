import { useEffect, useState } from 'react';
import type { StorageAdapter } from '../api/storageAdapter';
import { describeError, type SaveController } from '../features/projects/saveController';
import { HintSteps } from '../features/studio/HintStepsList';

// Per-session memory, keyed by user id (Req 15.2, 15.3). 'show' = starter created, hint not yet dismissed.
const storageKey = (userId: string) => `starterHint:${userId}`;

function readFlag(userId: string): string | null {
  try {
    return sessionStorage.getItem(storageKey(userId));
  } catch {
    return null;
  }
}

function writeFlag(userId: string, value: 'show' | 'dismissed'): void {
  try {
    sessionStorage.setItem(storageKey(userId), value);
  } catch {
    // Storage blocked: the hint still works for this page view.
  }
}

// Users already checked in this page load. Stops React StrictMode's double effect from creating twice.
const checked = new Set<string>();

/** Test helper: forget which users were already checked. */
export function resetStarterCheck(): void {
  checked.clear();
}

interface Props {
  userId: string;
  adapter: StorageAdapter;
  controller: SaveController;
}

/**
 * When the user has no Projects, creates and opens a starter Project and shows the guided hint.
 * Dismissing hides the hint for the rest of the session (Req 15.2, 15.3).
 */
export function StarterHint({ userId, adapter, controller }: Props) {
  const [visible, setVisible] = useState(() => readFlag(userId) === 'show');

  useEffect(() => {
    if (checked.has(userId)) return;
    checked.add(userId);
    void (async () => {
      try {
        const page = await adapter.list(1, 1);
        if (page.total !== 0) return;
        if (await controller.openStarter()) {
          if (readFlag(userId) !== 'dismissed') {
            writeFlag(userId, 'show');
            setVisible(true);
          }
        }
      } catch (e) {
        // Nothing was created. Show the usual message and allow a later retry.
        checked.delete(userId);
        controller.setMessage(describeError(e, 'open'));
      }
    })();
  }, [userId, adapter, controller]);

  if (!visible) return null;
  return (
    <HintSteps
      onDismiss={() => {
        writeFlag(userId, 'dismissed');
        setVisible(false);
      }}
    />
  );
}
