// Suggestion preview layer (Req 8.4, design: "Preview layer for Suggestions").
// A second scheduler on the SAME Transport, so the candidate plays in time with the existing
// Tracks. It has its own voices (the mixer's preview voices, wired to the master limiter), and it
// holds the candidate in this module. It reads the Project only through selectors and never calls
// a store action, so "preview does not change the Project" is true by construction.
//
// Choice: the preview is audible even when the target Track is muted or another Track is soloed.
// It is an audition, not a Track. The target Track's own notes keep playing as normal.
// Time is in ticks until the last step, where hits become seconds (Req 16.1).
import * as Tone from 'tone';
import { barTicks, stepTicks, ticksToSeconds } from '../domain/ticks';
import type { DrumLane, DrumPattern, Note, Suggestion, Track } from '../domain/types';
import { selectBpm, selectLoopBars, type DocState } from '../store/selectors';
import { DRUM_VELOCITY, hitsInWindow } from './scheduler';
import type { Voices } from './voices';

const DRUM_LANES: readonly DrumLane[] = ['kick', 'snare', 'closed_hat', 'open_hat'];

export interface PreviewLayerOptions {
  /** Read-only access to the Project state (e.g. `useProjectStore.getState`). */
  getState: () => DocState;
  /** Dedicated preview voices, routed to the master output (not through a Track channel). */
  voices: Pick<Voices, 'triggerNote' | 'triggerDrum'>;
}

export interface PreviewLayer {
  /** Replaces any current preview. Schedules at once when the Transport is running. */
  start(suggestion: Suggestion): void;
  /** Removes the preview. The Transport is not touched. */
  stop(): void;
  isActive(): boolean;
  /** Transport started or resumed: schedule the preview if one is set. */
  onPlay(): void;
  /** Transport paused or stopped: unschedule, keep the candidate. */
  onHalt(): void;
}

/** A throwaway Track that lets the preview reuse hitsInWindow. It is never put in a store. */
export function candidateToTrack(suggestion: Suggestion): Track | null {
  const p = suggestion.pattern;
  const base = { id: '__preview__', name: 'Preview', voicePreset: 'preview', mixer: { volume: 1, mute: false, solo: false } };
  if (p.kind === 'drums') {
    const steps = {} as Record<DrumLane, boolean[]>;
    for (const lane of DRUM_LANES) {
      const row = new Array<boolean>(p.stepCount).fill(false);
      for (const s of p.steps[lane] ?? []) if (s >= 0 && s < p.stepCount) row[s] = true;
      steps[lane] = row;
    }
    const drumPattern: DrumPattern = { stepCount: p.stepCount, steps };
    return { ...base, type: 'drums', notes: [], drumPattern };
  }
  if (suggestion.layer === 'drums') return null; // notes cannot be a drum layer
  const notes: Note[] = p.notes.map((n, i) => ({ ...n, id: `preview-${i}` }));
  return { ...base, type: suggestion.layer, notes };
}

export function createPreviewLayer(options: PreviewLayerOptions): PreviewLayer {
  const { getState, voices } = options;
  let track: Track | null = null;
  let eventId: number | null = null;

  function onStep(time: number): void {
    if (!track) return;
    const transport = Tone.getTransport();
    const state = getState();
    const loopTicks = selectLoopBars(state) * barTicks;
    const windowStart = Math.round(transport.getTicksAtTime(time)) % loopTicks;
    const bpm = selectBpm(state);
    for (const hit of hitsInWindow(track, windowStart, windowStart + stepTicks, loopTicks)) {
      const t = time + ticksToSeconds(hit.offsetTicks, bpm); // ticks -> seconds, audio boundary
      if (hit.kind === 'drum') voices.triggerDrum(hit.lane, t, DRUM_VELOCITY);
      else if (track.type !== 'drums') {
        voices.triggerNote(track.type, hit.note.pitch, ticksToSeconds(hit.note.durationTick, bpm), t, hit.note.velocity);
      }
    }
  }

  function schedule(): void {
    if (eventId !== null || !track) return;
    eventId = Tone.getTransport().scheduleRepeat(onStep, `${stepTicks}i`, 0);
  }

  function unschedule(): void {
    if (eventId === null) return;
    Tone.getTransport().clear(eventId);
    eventId = null;
  }

  return {
    start(suggestion) {
      unschedule(); // replaces the previous preview
      track = candidateToTrack(suggestion);
      if (track && Tone.getTransport().state === 'started') schedule();
    },
    stop() {
      unschedule();
      track = null;
    },
    isActive: () => track !== null,
    onPlay: schedule,
    onHalt: unschedule,
  };
}
