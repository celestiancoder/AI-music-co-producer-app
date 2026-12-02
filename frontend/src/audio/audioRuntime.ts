// App-wide audio wiring: mixer (per-Track voices + channels) -> scheduler -> engine, created once and lazily.
// audio/ must not import the Project_Store, so the app passes the store's read-only
// getter and subscribe function to initAudioRuntime() once at startup.
import * as Tone from 'tone';
import { selectBpm, selectLoopBars, selectLoopEnabled, type DocState } from '../store/selectors';
import { createPlayheadClock, type PlayheadClock } from './clock';
import { createAudioEngine, type AudioEngine } from './engine';
import { createMixer, type Mixer } from './mixer';
import { createPreviewLayer } from './preview';
import { createScheduler } from './scheduler';

/** Same shape as the Project_Store's `subscribe`: the listener gets the new and previous state. */
export type SubscribeFn = (listener: (state: DocState, prev: DocState) => void) => () => void;

export interface AudioRuntime {
  engine: AudioEngine;
  mixer: Mixer;
  /** One shared requestAnimationFrame playhead loop for all views (Req 16.2). */
  clock: PlayheadClock;
}

/** Tempo changes glide over this long, well inside the 100 ms limit (Req 1.3). */
const BPM_RAMP_SECONDS = 0.05;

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
    // BPM: glide the Transport tempo, no stop or restart (Req 1.3).
    if (selectBpm(state) !== selectBpm(prev)) Tone.getTransport().bpm.rampTo(selectBpm(state), BPM_RAMP_SECONDS);
    // Mixer: tracks added/removed, volume, mute, solo (Req 5.9, 5.10). Cheap and idempotent.
    if (state.doc.tracks !== prev.doc.tracks) runtime.mixer.sync(state);
  });
}

/** The engine and mixer. Created on first use. Throws if initAudioRuntime() was never called. */
export function getAudioRuntime(): AudioRuntime {
  if (runtime) return runtime;
  if (!getStateFn || !subscribeFn) throw new Error('initAudioRuntime() must be called before getAudioRuntime()');
  const getState = getStateFn;
  const mixer = createMixer();
  mixer.sync(getState());
  Tone.getTransport().bpm.value = selectBpm(getState());
  const scheduler = createScheduler({ getState, voices: (track) => mixer.voicesFor(track) });
  const suggestionPreview = createPreviewLayer({ getState, voices: mixer.preview });
  const engine = createAudioEngine({ getState, scheduler, preview: mixer.preview, suggestionPreview });
  const clock = createPlayheadClock(engine, {
    raf: (cb) => requestAnimationFrame(cb),
    caf: (h) => cancelAnimationFrame(h),
    now: () => performance.now(),
    getBpm: () => Tone.getTransport().bpm.value,
  });
  runtime = { engine, mixer, clock };
  return runtime;
}

/** Test helper: forget everything. */
export function resetAudioRuntimeForTests(): void {
  unsubscribe?.();
  unsubscribe = null;
  getStateFn = null;
  subscribeFn = null;
  runtime?.mixer.dispose();
  runtime = null;
}
