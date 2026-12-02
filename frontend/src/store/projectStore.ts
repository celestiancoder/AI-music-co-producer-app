// Project_Store. Holds the Project document plus meta (version, dirty tracking).
// The raw Zustand `set` is never exported. The only writer is `commit`, which is
// used by actions.ts alone (do not import it anywhere else). State is deep-frozen,
// so a direct mutation outside an action throws (Req 14.5).
import { freeze } from 'immer';
import { useStore } from 'zustand';
import { createStore } from 'zustand/vanilla';
import type { DrumPattern, ProjectDocument, ProjectMeta, Track, TrackType } from '../domain/types';

export const SCHEMA_VERSION = 1;
export const DEFAULT_BPM = 120;
export const DEFAULT_LOOP_BARS = 4;
export const DEFAULT_PROJECT_NAME = 'Untitled project';

export interface ProjectState {
  doc: ProjectDocument;
  meta: ProjectMeta;
}

let idCounter = 0;
/** Unique id within a Project. Uses crypto.randomUUID when available. */
export function newId(prefix: string): string {
  const uuid =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID()
      : `${Date.now().toString(36)}-${(idCounter++).toString(36)}-${Math.random().toString(36).slice(2)}`;
  return `${prefix}_${uuid}`;
}

export const emptyDrumPattern = (stepCount: 16 | 32 = 16): DrumPattern => ({
  stepCount,
  steps: {
    kick: Array<boolean>(stepCount).fill(false),
    snare: Array<boolean>(stepCount).fill(false),
    closed_hat: Array<boolean>(stepCount).fill(false),
    open_hat: Array<boolean>(stepCount).fill(false),
  },
});

const DEFAULT_TRACK_NAMES: Record<TrackType, string> = {
  drums: 'Drums',
  bass: 'Bass',
  chords: 'Chords',
  melody: 'Melody',
  lead: 'Lead',
};

export function createTrack(type: TrackType, name?: string): Track {
  const track: Track = {
    id: newId('track'),
    name: name ?? DEFAULT_TRACK_NAMES[type],
    type,
    voicePreset: 'default',
    mixer: { volume: 0.8, mute: false, solo: false },
    notes: [],
  };
  if (type === 'drums') track.drumPattern = emptyDrumPattern(16);
  return track;
}

/** BPM 120, key C, major, 4 bars, four empty Tracks (Req 1.1, 1.2, 1.7, 4.1). */
export function createDefaultDocument(): ProjectDocument {
  return {
    schemaVersion: SCHEMA_VERSION,
    settings: { bpm: DEFAULT_BPM, key: 0, scale: 'major', loop: { bars: DEFAULT_LOOP_BARS, enabled: true } },
    tracks: [createTrack('drums'), createTrack('bass'), createTrack('chords'), createTrack('melody')],
  };
}

export const createInitialMeta = (name: string = DEFAULT_PROJECT_NAME): ProjectMeta => ({
  projectId: null,
  name,
  revision: 0,
  version: 0,
  savedVersion: 0,
  saveStatus: 'saved',
});

const makeState = (doc: ProjectDocument, meta: ProjectMeta): ProjectState =>
  freeze({ doc, meta }, true);

const store = createStore<ProjectState>(() => makeState(createDefaultDocument(), createInitialMeta()));

/** Read-only snapshot of the store. */
export const getState = (): ProjectState => store.getState();

export const subscribe = store.subscribe;

/** React hook. Pass a selector so components re-render only when their slice changes. */
export function useProjectStore<T>(selector: (s: ProjectState) => T): T {
  return useStore(store, selector);
}

/** INTERNAL: used only by actions.ts. Replaces the state with a frozen copy. */
export function commit(doc: ProjectDocument, meta: ProjectMeta): void {
  store.setState(makeState(doc, meta), true);
}

/** Dirty flag: true when the Project changed since the last save (Req 12.9). */
export const isDirty = (s: ProjectState = getState()): boolean => s.meta.version !== s.meta.savedVersion;
