import { useEffect, useSyncExternalStore } from 'react';
import { ApiStorageAdapter, type StorageAdapter } from '../../api/storageAdapter';
import { isDirty, useProjectStore } from '../../store/projectStore';
import { createSaveController, type SaveController, type SaveUiState } from './saveController';

let defaults: { adapter: StorageAdapter; controller: SaveController } | null = null;

/** One shared adapter and controller backed by the real API. Created on first use. */
export function getDefaultStorage(): { adapter: StorageAdapter; controller: SaveController } {
  if (!defaults) {
    const adapter = new ApiStorageAdapter();
    defaults = { adapter, controller: createSaveController(adapter) };
  }
  return defaults;
}

export function useSaveUi(controller: SaveController): SaveUiState {
  return useSyncExternalStore(controller.subscribe, controller.getSnapshot);
}

/** True while the project has unsaved changes. */
export function useDirty(): boolean {
  return useProjectStore((s) => isDirty(s));
}

/** Asks the browser to warn before the tab closes while there are unsaved changes (Req 12.9). */
export function useBeforeUnloadWarning(dirty: boolean): void {
  useEffect(() => {
    if (!dirty) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [dirty]);
}
