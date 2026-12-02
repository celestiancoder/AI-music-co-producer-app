// UI-only state. Not part of the Project and never persisted (Req 14.8).
import { useStore } from 'zustand';
import { createStore } from 'zustand/vanilla';
import type { EditorTool, GridDivision } from '../domain/types';

export interface UiState {
  /** Playback position in ticks (the playhead itself is drawn imperatively). */
  playbackTick: number;
  selectedNoteIds: string[];
  gridDivision: GridDivision;
  selectedTrackId: string | null;
  tool: EditorTool;
  setPlaybackTick(tick: number): void;
  setSelectedNoteIds(ids: string[]): void;
  clearNoteSelection(): void;
  setGridDivision(d: GridDivision): void;
  selectTrack(id: string | null): void;
  setTool(t: EditorTool): void;
  reset(): void;
}

const initialData = (): Pick<
  UiState,
  'playbackTick' | 'selectedNoteIds' | 'gridDivision' | 'selectedTrackId' | 'tool'
> => ({
  playbackTick: 0,
  selectedNoteIds: [],
  gridDivision: '1/16',
  selectedTrackId: null,
  tool: 'draw',
});

export const uiStore = createStore<UiState>()((set) => ({
  ...initialData(),
  setPlaybackTick: (tick) => set({ playbackTick: tick }),
  setSelectedNoteIds: (ids) => set({ selectedNoteIds: [...ids] }),
  clearNoteSelection: () => set({ selectedNoteIds: [] }),
  setGridDivision: (d) => set({ gridDivision: d }),
  // Changing the Track drops the note selection, since those notes are on another Track.
  selectTrack: (id) =>
    set((s) => (s.selectedTrackId === id ? s : { selectedTrackId: id, selectedNoteIds: [] })),
  setTool: (t) => set({ tool: t }),
  reset: () => set(initialData()),
}));

export function useUiStore<T>(selector: (s: UiState) => T): T {
  return useStore(uiStore, selector);
}
