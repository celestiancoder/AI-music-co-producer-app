// Shared playhead clock (Req 2.3, 16.2, 16.8).
// ONE requestAnimationFrame loop runs only while the engine plays. Consumers (drum grid, piano roll)
// subscribe and draw imperatively. There is no React state here.
// The position comes from engine.getPositionTicks(), which already subtracts output latency (Req 16.1).
// A watchdog re-anchors the clock when the playhead is more than 50 ms off for more than 500 ms,
// without touching the Transport (Req 16.8).
import { PPQ } from '../domain/ticks';
import type { AudioEngine } from './engine';

/** Playhead offset that counts as drift. */
export const DRIFT_LIMIT_MS = 50;
/** Drift must last longer than this before a resync (Req 16.8). */
export const DRIFT_PERSIST_MS = 500;

export type PlayheadListener = (positionTicks: number, playing: boolean) => void;

export interface PlayheadClock {
  /**
   * The listener runs every animation frame while playing, and once with the final position
   * when playback pauses or stops (playing = false). Returns an unsubscribe function.
   */
  subscribe(listener: PlayheadListener): () => void;
}

export interface PlayheadClockOptions {
  raf: (cb: (frameTime: number) => void) => number;
  caf?: (handle: number) => void;
  /** Milliseconds, monotonic (e.g. performance.now). */
  now: () => number;
  /** Current tempo, used by the default drift measurement. */
  getBpm?: () => number;
  /**
   * Playhead offset in ms from where it should be. Injectable for tests.
   * Default: position versus the ticks that should have elapsed since the last anchor.
   */
  measureDriftMs?: (positionTicks: number, nowMs: number) => number;
}

export type ClockEngine = Pick<AudioEngine, 'isPlaying' | 'getPositionTicks' | 'onPlayStateChange'>;

export function createPlayheadClock(engine: ClockEngine, options: PlayheadClockOptions): PlayheadClock {
  const { raf, now } = options;
  const caf = options.caf ?? (() => undefined);
  const listeners = new Set<PlayheadListener>();
  let handle: number | null = null;
  let anchor: { ticks: number; at: number } | null = null;
  let driftSince: number | null = null;

  const defaultDrift = (ticks: number, nowMs: number): number => {
    if (!anchor) return 0;
    const bpm = options.getBpm?.();
    if (!bpm) return 0;
    const expected = anchor.ticks + ((nowMs - anchor.at) * bpm * PPQ) / 60000;
    if (ticks < anchor.ticks) return 0; // loop wrapped, the caller re-anchors
    return ((ticks - expected) * 60000) / (bpm * PPQ);
  };
  const measure = options.measureDriftMs ?? defaultDrift;

  function emit(ticks: number, playing: boolean): void {
    for (const l of [...listeners]) l(ticks, playing);
  }

  function reanchor(ticks: number, at: number): void {
    anchor = { ticks, at };
    driftSince = null;
  }

  function frame(): void {
    handle = null;
    if (!engine.isPlaying()) return;
    const t = now();
    let ticks = engine.getPositionTicks();
    if (!anchor || ticks < anchor.ticks) reanchor(ticks, t); // first frame, or the loop wrapped
    if (Math.abs(measure(ticks, t)) > DRIFT_LIMIT_MS) {
      driftSince ??= t;
      if (t - driftSince > DRIFT_PERSIST_MS) {
        // Resynchronise in this frame (well inside 100 ms). The Transport keeps running.
        ticks = engine.getPositionTicks();
        reanchor(ticks, t);
      }
    } else {
      driftSince = null;
    }
    emit(ticks, true);
    handle = raf(frame);
  }

  function startLoop(): void {
    if (handle !== null) return;
    anchor = null;
    driftSince = null;
    handle = raf(frame);
  }

  function stopLoop(): void {
    if (handle !== null) {
      caf(handle);
      handle = null;
    }
  }

  engine.onPlayStateChange((playing) => {
    if (playing) {
      if (listeners.size > 0) startLoop();
    } else {
      stopLoop();
      anchor = null;
      emit(engine.getPositionTicks(), false);
    }
  });

  return {
    subscribe(listener) {
      listeners.add(listener);
      if (engine.isPlaying()) startLoop();
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) stopLoop();
      };
    },
  };
}
