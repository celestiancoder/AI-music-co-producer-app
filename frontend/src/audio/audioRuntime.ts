// App-wide audio wiring: voices -> scheduler -> engine, created once and lazily.
// audio/ must not import the Project_Store, so the app passes the store's read-only
// getter and subscribe function to initAudioRuntime() once at startup.
import * as Tone from 'tone';
import { selectLoopBars, selectLoopEnabled, type DocState } from '../store/selectors';
import { createAudioEngine, type AudioEngine } from './engine';
import { createScheduler } from './scheduler';
import { createVoices, TRACK_TYPES, type PreviewVoices, type Voices } from './voices';

/** Same shape as the Project_Store's `subscribe`: the listener gets the new and previous state. */
export type SubscribeFn = (listener: (state: DocState, prev: DocState) => void) => () => void;

export interface AudioRuntime {
  engine: AudioEngine;
  voices: Voices & PreviewVoices;
}

let getStateFn: (() => DocState) | null = null;
let subscribeFn: SubscribeFn | null = null;
let unsubscribe: (() => void) | null = null;
let runtime: AudioRuntime | null = null;

/** Call once from the app. Does not touch Tone, so it is safe before any user gesture. */
export function initAudioRuntime(getState: () => DocState, subscribe: SubscribeFn): void {
  unsubscribe?.();
  getStateFn = getState;
  subscribeFn = subscribe;
  unsubscribe = subscribe((state, prev) => {
    if (!runtime) return; // nothing to sync until the engine exists
    // Loop_Region changes (Req 5.8).
    if (selectLoopBars(state) !== selectLoopBars(prev) || selectLoopEnabled(state) !== selectLoopEnabled(prev)) {
      runtime.engine.syncLoop();
    }
    // TODO(task 10.1): BPM subscriber (Transport bpm) goes here.
    // TODO(task 10.1): mixer subscriber (per-Track volume, mute, solo) goes here.
  });
}

/** The engine and voices. Created on first use. Throws if initAudioRuntime() was never called. */
export function getAudioRuntime(): AudioRuntime {
  if (runtime) return runtime;
  if (!getStateFn || !subscribeFn) throw new Error('initAudioRuntime() must be called before getAudioRuntime()');
  const getState = getStateFn;
  const voices = createVoices();
  // Straight to the speakers for now. The per-Track mixer replaces this in task 10.1.
  for (const key of TRACK_TYPES) voices.outputs[key].connect(Tone.getDestination());
  const scheduler = createScheduler({ getState, voices });
  const engine = createAudioEngine({ getState, scheduler, preview: voices });
  runtime = { engine, voices };
  return runtime;
}

/** Test helper: forget everything. */
export function resetAudioRuntimeForTests(): void {
  unsubscribe?.();
  unsubscribe = null;
  getStateFn = null;
  subscribeFn = null;
  runtime = null;
}
