// Audio_Engine core: AudioContext start, play / pause / stop, position, loop points.
// Reads the Project only through store/selectors (state is injected as a getter), never
// calls a store action and keeps no copy of notes (Req 5.12, 14.7).
// Time is in ticks (480 per quarter). Sounds are scheduled on the Tone.js Transport only,
// by the scheduler (task 8.3) through the SchedulerHook below.
import * as Tone from 'tone';
import { PPQ, barTicks } from '../domain/ticks';
import { selectLoopBars, selectLoopEnabled, type DocState } from '../store/selectors';
import type { Suggestion, TrackType } from '../domain/types';
import type { PreviewLayer } from './preview';
import type { PreviewVoices } from './voices';

/** Longest a click preview can sound (Req 3.10). */
export const PREVIEW_MAX_MS = 1000;
const PREVIEW_VELOCITY = 100;

/** How long start() waits for the AudioContext to become "running" (Req 5.11). */
export const AUDIO_START_TIMEOUT_MS = 3000;

/** Message the UI shows when audio cannot start. */
export const AUDIO_START_FAILURE_MESSAGE = 'Audio could not start';

export type StartResult =
  | { ok: true }
  | { ok: false; reason: 'timeout' | 'error'; message: string };

/** Lets the scheduler (8.3) and voices (8.2) follow the Transport without the engine knowing them. */
export interface SchedulerHook {
  /** Called after the Transport has started or resumed. Schedule on the Transport here. */
  onPlay(): void;
  /** Called after the Transport has paused or stopped. Silence voices here. */
  onHalt(): void;
}

export interface AudioEngineOptions {
  /** Read-only access to the Project state (e.g. `useProjectStore.getState`). */
  getState: () => DocState;
  scheduler?: SchedulerHook;
  /** Held-note voices for click previews (from createVoices()). Without it, previews are silent. */
  preview?: PreviewVoices;
  /** Suggestion preview layer (audio/preview.ts). Without it, startPreview does nothing. */
  suggestionPreview?: PreviewLayer;
}

export interface AudioEngine {
  /** Resume the AudioContext on a user gesture. Never throws. Leaves the Transport stopped on failure. */
  start(): Promise<StartResult>;
  play(): void;
  pause(): void;
  stop(): void;
  getPositionTicks(): number;
  /** Re-apply loop points from the Project (call when the Loop_Region changes). */
  syncLoop(): void;
  isPlaying(): boolean;
  /** Called after play, pause or stop changes isPlaying(). Returns an unsubscribe function. */
  onPlayStateChange(listener: (playing: boolean) => void): () => void;
  /**
   * Starts a note now (no Transport needed) and holds it until releasePreview() or maxMs.
   * Does nothing before a successful start() or for drums. Never touches the Project_Store.
   */
  previewNote(pitch: number, trackType: TrackType, maxMs?: number): void;
  /** Ends the current preview note (pointer release). Safe to call when nothing sounds. */
  releasePreview(): void;
  /**
   * Plays the Suggestion's pattern together with the Tracks, in time with the loop. Replaces any
   * current Suggestion preview and starts the Transport if it is stopped. Never touches the
   * Project_Store (Req 8.4). Does nothing before a successful start().
   */
  startPreview(suggestion: Suggestion): void;
  /** Stops the Suggestion preview. Stops the Transport only if the preview started it. */
  stopPreview(): void;
}

export function createAudioEngine(options: AudioEngineOptions): AudioEngine {
  const { getState, scheduler, preview, suggestionPreview } = options;
  let started = false;
  /** True when startPreview() (not the user) started the Transport. */
  let previewStartedTransport = false;
  let active: { trackType: Exclude<TrackType, 'drums'>; pitch: number; timerId: number } | null = null;

  function endPreview(): void {
    if (!active) return;
    const { trackType, pitch, timerId } = active;
    active = null;
    // Tone's own context timer, cleared on release. Not used to schedule music.
    Tone.getContext().clearTimeout(timerId);
    preview?.releaseNote(trackType, pitch, Tone.now());
  }
  let startPromise: Promise<StartResult> | null = null;

  const transport = () => Tone.getTransport();

  const playListeners = new Set<(playing: boolean) => void>();
  let lastPlaying = false;
  function notifyPlayState(): void {
    const playing = transport().state === 'started';
    if (playing === lastPlaying) return;
    lastPlaying = playing;
    for (const l of [...playListeners]) l(playing);
  }

  function applyLoop(): void {
    const t = transport();
    t.PPQ = PPQ;
    const state = getState();
    const loopTicks = selectLoopBars(state) * barTicks;
    t.setLoopPoints(0, `${loopTicks}i`);
    t.loop = selectLoopEnabled(state);
  }

  function doStart(): Promise<StartResult> {
    return new Promise<StartResult>((resolve) => {
      let settled = false;
      const finish = (r: StartResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(r);
      };
      const timeout: StartResult = { ok: false, reason: 'timeout', message: AUDIO_START_FAILURE_MESSAGE };
      const timer = setTimeout(() => finish(timeout), AUDIO_START_TIMEOUT_MS);
      Tone.start().then(
        () => {
          if (Tone.getContext().state === 'running') {
            started = true;
            applyLoop();
            finish({ ok: true });
          } else {
            finish(timeout);
          }
        },
        () => finish({ ok: false, reason: 'error', message: AUDIO_START_FAILURE_MESSAGE }),
      );
    });
  }

  const self: AudioEngine = {
    start() {
      if (started && Tone.getContext().state === 'running') return Promise.resolve({ ok: true });
      if (!startPromise) {
        startPromise = doStart().finally(() => {
          startPromise = null;
        });
      }
      return startPromise;
    },

    play() {
      if (!started) return; // nothing plays before a successful start()
      previewStartedTransport = false; // a user Play takes over from a preview-started Transport
      applyLoop();
      const t = transport();
      if (t.state === 'started') return;
      t.start();
      scheduler?.onPlay();
      suggestionPreview?.onPlay();
      notifyPlayState();
    },

    pause() {
      previewStartedTransport = false; // the user now controls the Transport
      const t = transport();
      if (t.state !== 'started') return;
      t.pause(); // keeps the position
      scheduler?.onHalt();
      suggestionPreview?.onHalt(); // the candidate is kept and resumes on play
      notifyPlayState();
    },

    stop() {
      previewStartedTransport = false;
      suggestionPreview?.stop(); // design: preview ends when playback stops
      const t = transport();
      t.stop();
      t.ticks = 0; // Loop_Region starts at tick 0
      scheduler?.onHalt();
      notifyPlayState();
    },

    startPreview(suggestion) {
      if (!suggestionPreview || !started) return;
      const wasStopped = transport().state !== 'started';
      suggestionPreview.start(suggestion); // replaces the previous preview
      if (wasStopped) {
        self.play(); // schedules the Tracks and the preview (play() clears the flag, so set it after)
        previewStartedTransport = transport().state === 'started';
      }
    },

    stopPreview() {
      if (!suggestionPreview) return;
      suggestionPreview.stop();
      if (previewStartedTransport) self.stop();
      previewStartedTransport = false;
    },

    getPositionTicks() {
      const t = transport();
      const ticks = t.ticks;
      if (t.state !== 'started') return ticks;
      // The audible position trails the clock by the output latency (Req 16.1).
      const raw = Tone.getContext().rawContext as { outputLatency?: number; baseLatency?: number };
      const latencySec = raw.outputLatency ?? raw.baseLatency ?? 0;
      const lag = Math.round((latencySec * t.bpm.value * PPQ) / 60);
      const shifted = ticks - lag;
      if (shifted >= 0) return shifted;
      const loopTicks = selectLoopBars(getState()) * barTicks;
      return selectLoopEnabled(getState()) ? shifted + loopTicks : 0;
    },

    syncLoop: applyLoop,

    isPlaying() {
      return transport().state === 'started';
    },

    onPlayStateChange(listener) {
      playListeners.add(listener);
      return () => {
        playListeners.delete(listener);
      };
    },

    previewNote(pitch, trackType, maxMs = PREVIEW_MAX_MS) {
      if (!preview || !started || trackType === 'drums') return;
      endPreview();
      const limitMs = Math.min(Math.max(maxMs, 0), PREVIEW_MAX_MS);
      preview.attackNote(trackType, pitch, Tone.now(), PREVIEW_VELOCITY);
      const timerId = Tone.getContext().setTimeout(endPreview, limitMs / 1000) as number;
      active = { trackType, pitch, timerId };
    },

    releasePreview: endPreview,
  };
  return self;
}
