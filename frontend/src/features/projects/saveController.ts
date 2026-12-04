// Save controller (Req 12.1 to 12.7, 12.12, 12.18, 15.9). Plain TypeScript, no React.
// It talks to a StorageAdapter and to the store's named actions only. It never overwrites a newer
// server version silently: a ConflictError opens a choice (save as copy, or reload the server version).
import { AuthExpiredError } from '../../api/client';
import {
  ApiRequestError,
  ConflictError,
  InvalidDocumentError,
  NameConflictError,
  NetworkError,
  NotFoundError,
  type StorageAdapter,
} from '../../api/storageAdapter';
import { createDemoDocument, DEMO_PROJECT_NAME } from '../../domain/demoProject';
import { PROJECT_NAME_MAX } from '../../domain/validation';
import { loadProject, markSaved, newProject, renameProject } from '../../store/actions';
import { createDefaultDocument, getState } from '../../store/projectStore';

export const STARTER_PROJECT_NAME = 'My first song';

export type SavePhase = 'idle' | 'saving' | 'failed' | 'unavailable' | 'conflict';

export interface SaveUiState {
  phase: SavePhase;
  /** Plain-language message for the last problem, or null. */
  message: string | null;
  /** True after the session expired. The in-memory project is kept. */
  authExpired: boolean;
}

export const SIGN_IN_AGAIN_MESSAGE = 'Please sign in again. Your project is still here and nothing was lost.';

/** Turns any error into a short plain-language sentence. */
export function describeError(e: unknown, action: 'save' | 'open' | 'other' = 'other'): string {
  if (e instanceof AuthExpiredError) return SIGN_IN_AGAIN_MESSAGE;
  if (e instanceof NetworkError) return 'Saving is unavailable right now. You can keep working and try again later.';
  if (e instanceof NameConflictError) return 'You already have a project with that name. Please choose another name.';
  if (e instanceof NotFoundError) return 'That project could not be found. It may have been deleted.';
  if (e instanceof InvalidDocumentError) {
    return `This project cannot be opened: ${e.message} Your saved copy was not changed.`;
  }
  if (e instanceof ConflictError) return 'This project was changed somewhere else.';
  if (e instanceof ApiRequestError) {
    return action === 'save'
      ? 'The project could not be saved. Please try again.'
      : 'Something went wrong. Please try again.';
  }
  return 'Something went wrong. Please try again.';
}

/** Text shown next to the Save button. */
export function saveStatusText(ui: SaveUiState, dirty: boolean): string {
  if (ui.phase === 'saving') return 'saving...';
  if (ui.phase === 'unavailable') return 'saving unavailable';
  if (ui.phase === 'failed' || ui.phase === 'conflict') return 'save failed';
  return dirty ? 'unsaved changes' : 'saved';
}

/** "Name (copy)", "Name (copy 2)", ... cut so the whole name stays within 100 characters. */
export function copyName(base: string, attempt: number): string {
  const suffix = attempt <= 1 ? ' (copy)' : ` (copy ${attempt})`;
  return base.slice(0, PROJECT_NAME_MAX - suffix.length) + suffix;
}

const IDLE: SaveUiState = { phase: 'idle', message: null, authExpired: false };

export interface SaveController {
  getSnapshot(): SaveUiState;
  subscribe(listener: () => void): () => void;
  save(): Promise<void>;
  saveAsCopy(): Promise<void>;
  reloadServerVersion(): Promise<void>;
  /** Loads a stored project. On any error nothing is loaded and stored data is untouched. */
  open(id: string): Promise<boolean>;
  /** Copies the bundled demo into the user's account (POST /projects) and opens it. */
  openDemo(): Promise<boolean>;
  /** Creates the starter project (default document) with POST /projects and opens it (Req 15.2). */
  openStarter(): Promise<boolean>;
  /** Starts a fresh project. */
  startNew(): void;
  dismiss(): void;
  setMessage(message: string | null, authExpired?: boolean): void;
}

export function createSaveController(adapter: StorageAdapter): SaveController {
  let state: SaveUiState = IDLE;
  const listeners = new Set<() => void>();
  let busy = false;

  const set = (next: SaveUiState) => {
    state = next;
    listeners.forEach((l) => l());
  };

  /** Records a failure from a save-like call. */
  const fail = (e: unknown) => {
    if (e instanceof AuthExpiredError) {
      set({ phase: 'failed', message: describeError(e), authExpired: true });
    } else if (e instanceof NetworkError) {
      set({ phase: 'unavailable', message: describeError(e), authExpired: false });
    } else if (e instanceof ConflictError) {
      set({ phase: 'conflict', message: null, authExpired: false });
    } else {
      set({ phase: 'failed', message: describeError(e, 'save'), authExpired: false });
    }
  };

  async function save(): Promise<void> {
    if (busy) return;
    busy = true;
    const { doc, meta } = getState();
    const sentVersion = meta.version;
    set({ phase: 'saving', message: null, authExpired: false });
    try {
      const stored =
        meta.projectId === null
          ? await adapter.create(meta.name, doc)
          : await adapter.save(meta.projectId, doc, meta.revision);
      if (meta.projectId === null) {
        // First save: the store learns the new id by loading the stored project. If the user kept editing
        // meanwhile, keep their newer document and mark it as unsaved again.
        const current = getState();
        if (current.meta.version === sentVersion) {
          loadProject(stored);
        } else {
          loadProject({ ...stored, document: current.doc, name: current.meta.name });
          renameProject(current.meta.name);
        }
      } else {
        markSaved(sentVersion, stored.revision);
      }
      set(IDLE);
    } catch (e) {
      fail(e);
    } finally {
      busy = false;
    }
  }

  async function saveAsCopy(): Promise<void> {
    if (busy) return;
    busy = true;
    const { doc, meta } = getState();
    set({ phase: 'saving', message: null, authExpired: false });
    try {
      for (let attempt = 1; attempt <= 20; attempt++) {
        try {
          const stored = await adapter.create(copyName(meta.name, attempt), doc);
          loadProject(stored);
          set(IDLE);
          return;
        } catch (e) {
          if (!(e instanceof NameConflictError)) throw e;
        }
      }
      set({ phase: 'failed', message: 'Could not find a free name for the copy. Please rename the project and try again.', authExpired: false });
    } catch (e) {
      fail(e);
      // A conflict while creating a copy cannot happen; keep the choice open if it somehow does.
    } finally {
      busy = false;
    }
  }

  async function reloadServerVersion(): Promise<void> {
    const id = getState().meta.projectId;
    if (id === null || busy) return;
    busy = true;
    try {
      const stored = await adapter.get(id);
      const result = loadProject(stored);
      if (!result.ok) {
        set({ phase: 'conflict', message: describeError(new InvalidDocumentError(result.error.message)), authExpired: false });
        return;
      }
      set(IDLE);
    } catch (e) {
      // Keep the conflict dialog open so the user can still save a copy.
      set({
        phase: 'conflict',
        message: describeError(e, 'open'),
        authExpired: e instanceof AuthExpiredError,
      });
    } finally {
      busy = false;
    }
  }

  async function open(id: string): Promise<boolean> {
    try {
      const stored = await adapter.get(id);
      const result = loadProject(stored);
      if (!result.ok) {
        set({ ...IDLE, message: describeError(new InvalidDocumentError(result.error.message)) });
        return false;
      }
      set(IDLE);
      return true;
    } catch (e) {
      set({ ...IDLE, message: describeError(e, 'open'), authExpired: e instanceof AuthExpiredError });
      return false;
    }
  }

  async function openDemo(): Promise<boolean> {
    if (busy) return false;
    busy = true;
    set({ phase: 'saving', message: null, authExpired: false });
    try {
      for (let attempt = 0; attempt < 20; attempt++) {
        const name = attempt === 0 ? DEMO_PROJECT_NAME : copyName(DEMO_PROJECT_NAME, attempt);
        try {
          const stored = await adapter.create(name, createDemoDocument());
          const result = loadProject(stored);
          if (!result.ok) {
            set({ ...IDLE, message: describeError(new InvalidDocumentError(result.error.message)) });
            return false;
          }
          set(IDLE);
          return true;
        } catch (e) {
          if (!(e instanceof NameConflictError)) throw e;
        }
      }
      set({ ...IDLE, message: 'Could not open the demo. Please rename your existing demo project and try again.' });
      return false;
    } catch (e) {
      set({ ...IDLE, message: describeError(e, 'open'), authExpired: e instanceof AuthExpiredError });
      return false;
    } finally {
      busy = false;
    }
  }

  async function openStarter(): Promise<boolean> {
    if (busy) return false;
    busy = true;
    set({ phase: 'saving', message: null, authExpired: false });
    try {
      const stored = await adapter.create(STARTER_PROJECT_NAME, createDefaultDocument());
      const result = loadProject(stored);
      if (!result.ok) {
        set({ ...IDLE, message: describeError(new InvalidDocumentError(result.error.message)) });
        return false;
      }
      set(IDLE);
      return true;
    } catch (e) {
      fail(e);
      return false;
    } finally {
      busy = false;
    }
  }

  return {
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    save,
    saveAsCopy,
    reloadServerVersion,
    open,
    openDemo,
    openStarter,
    startNew() {
      newProject();
      set(IDLE);
    },
    dismiss: () => set(state.phase === 'conflict' ? { ...IDLE, phase: 'failed' } : { ...state, message: null }),
    setMessage: (message, authExpired = false) => set({ ...state, message, authExpired }),
  };
}
