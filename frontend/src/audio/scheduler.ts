// Pull-per-16th scheduler (design: "Audio playback and synchronisation", option B).
// One Transport.scheduleRepeat callback fires every 120 ticks and reads the notes that start
// in that window straight from the store. Edits are therefore heard on the next pass with no
// rebuild step (Req 2.4, 2.5, 5.12, 14.7). The only cache is a derived index keyed by the
// Track `notes` array reference; Immer gives a new array after every edit, so it is rebuilt lazily.
// Time is in ticks everywhere except the last step, where hits become Tone seconds (Req 16.1).
import * as Tone from 'tone';
import { barTicks, stepTicks, ticksToSeconds } from '../domain/ticks';
import type { DrumLane, Note, Track } from '../domain/types';
import { selectAudibleTrackIds, selectBpm, selectLoopBars, type DocState } from '../store/selectors';
import type { SchedulerHook } from './engine';
import type { Voices } from './voices';

/** Drum hits have no stored velocity. A fixed, fairly strong value is used. */
export const DRUM_VELOCITY = 100;

const DRUM_LANE_ORDER: readonly DrumLane[] = ['kick', 'snare', 'closed_hat', 'open_hat'];

export type Hit =
  | { kind: 'note'; offsetTicks: number; note: Note }
  | { kind: 'drum'; offsetTicks: number; lane: DrumLane };

// ---- derived index: notes array -> (window index -> notes starting in that 16th) ----
const noteIndex = new WeakMap<readonly Note[], Map<number, Note[]>>();

function indexFor(notes: readonly Note[]): Map<number, Note[]> {
  let idx = noteIndex.get(notes);
  if (!idx) {
    idx = new Map();
    for (const n of notes) {
      const w = Math.floor(n.startTick / stepTicks);
      const bucket = idx.get(w);
      if (bucket) bucket.push(n);
      else idx.set(w, [n]);
    }
    noteIndex.set(notes, idx);
  }
  return idx;
}

/** Hits whose tick is in [from, to), both already inside [0, loopTicks]. */
function collect(track: Track, from: number, to: number, shift: number, out: Hit[]): void {
  if (to <= from) return;
  if (track.type === 'drums') {
    const p = track.drumPattern;
    if (!p) return;
    const first = Math.ceil(from / stepTicks);
    for (let s = first; s * stepTicks < to; s++) {
      const step = s % p.stepCount;
      for (const lane of DRUM_LANE_ORDER) {
        if (p.steps[lane]?.[step]) out.push({ kind: 'drum', offsetTicks: s * stepTicks - from + shift, lane });
      }
    }
    return;
  }
  const idx = indexFor(track.notes);
  const lastWindow = Math.floor((to - 1) / stepTicks);
  for (let w = Math.floor(from / stepTicks); w <= lastWindow; w++) {
    const bucket = idx.get(w);
    if (!bucket) continue;
    for (const n of bucket) {
      if (n.startTick >= from && n.startTick < to) {
        out.push({ kind: 'note', offsetTicks: n.startTick - from + shift, note: n });
      }
    }
  }
}

/**
 * Hits that start in [startTick, endTick) of the loop. Only ticks in [0, loopTicks) count, so a
 * note at exactly loopTicks never sounds (no double trigger at the loop point, Req 5.5).
 * A window that runs past loopTicks continues at tick 0. offsetTicks is relative to startTick.
 */
export function hitsInWindow(track: Track, startTick: number, endTick: number, loopTicks: number): Hit[] {
  const out: Hit[] = [];
  if (loopTicks <= 0 || endTick <= startTick) return out;
  const start = ((startTick % loopTicks) + loopTicks) % loopTicks;
  const end = start + (endTick - startTick);
  collect(track, start, Math.min(end, loopTicks), 0, out);
  if (end > loopTicks) collect(track, 0, Math.min(end - loopTicks, loopTicks), loopTicks - start, out);
  return out;
}

export interface SchedulerOptions {
  /** Read-only access to the Project state (e.g. `useProjectStore.getState`). */
  getState: () => DocState;
  /** One shared voice set, or a function that picks the voices (and so the gain stage) of each Track. */
  voices: Pick<Voices, 'triggerNote' | 'triggerDrum'> | ((track: Track) => Pick<Voices, 'triggerNote' | 'triggerDrum'>);
}

/** Scheduler that plugs into the engine's SchedulerHook. */
export function createScheduler(options: SchedulerOptions): SchedulerHook {
  const { getState, voices: voicesOpt } = options;
  let eventId: number | null = null;

  function onStep(time: number): void {
    const transport = Tone.getTransport();
    const state = getState();
    const loopTicks = selectLoopBars(state) * barTicks;
    const windowStart = Math.round(transport.getTicksAtTime(time)) % loopTicks;
    const audible = new Set(selectAudibleTrackIds(state)); // mute / solo at schedule time
    const bpm = selectBpm(state);
    for (const track of state.doc.tracks) {
      if (!audible.has(track.id)) continue;
      const voices = typeof voicesOpt === 'function' ? voicesOpt(track) : voicesOpt;
      for (const hit of hitsInWindow(track, windowStart, windowStart + stepTicks, loopTicks)) {
        const t = time + ticksToSeconds(hit.offsetTicks, bpm); // ticks -> seconds, audio boundary
        if (hit.kind === 'drum') {
          voices.triggerDrum(hit.lane, t, DRUM_VELOCITY);
        } else if (track.type !== 'drums') {
          voices.triggerNote(
            track.type,
            hit.note.pitch,
            ticksToSeconds(hit.note.durationTick, bpm),
            t,
            hit.note.velocity,
          );
        }
      }
    }
  }

  return {
    onPlay() {
      if (eventId !== null) return;
      eventId = Tone.getTransport().scheduleRepeat(onStep, `${stepTicks}i`, 0);
    },
    onHalt() {
      if (eventId === null) return;
      Tone.getTransport().clear(eventId);
      eventId = null;
    },
  };
}
