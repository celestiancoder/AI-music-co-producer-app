// Per-Track mixer (Req 5.9, 5.10, 14.7).
//
// Design decision: every Track owns a small voice set plus its own Tone.Channel
//   voices (only this Track's type) -> Channel -> master Limiter -> speakers.
// Voices used to be shared per Track type, which made it impossible to give two Tracks of the
// same type different volumes or mute states. A per-Track voice set costs a few extra synth
// nodes (at most 16 Tracks) and keeps volume, mute and solo correct per Track.
//
// The mixer only READS the project through selectors (never calls store actions). It never
// changes the stored volume: mute is applied on the Channel, not by editing the setting.
import * as Tone from 'tone';
import type { Track } from '../domain/types';
import { selectAudibleTrackIds, type DocState } from '../store/selectors';
import { createVoices, type PreviewVoices, type Voices } from './voices';

/** Volume changes are smoothed over this many seconds to avoid clicks (Req 5.9). */
export const VOLUME_RAMP_SECONDS = 0.01;

export type TrackVoices = Pick<Voices, 'triggerNote' | 'triggerDrum'>;

export interface Mixer {
  /** Voices for this Track. Creates the Track's channel on first use. */
  voicesFor(track: Track): TrackVoices;
  /** Match channels to the project: create missing, dispose removed, apply volume and mute/solo. */
  sync(state: DocState): void;
  /** Held-note voices for click previews. They go to the master limiter, not through a Track channel. */
  readonly preview: Voices & PreviewVoices;
  /** Number of live Track channels (for tests and debugging). */
  channelCount(): number;
  dispose(): void;
}

interface Strip {
  type: Track['type'];
  channel: Tone.Channel;
  voices: ReturnType<typeof createVoices>;
  volume: number; // last applied 0..1
  muted: boolean; // last applied
}

/** 0..1 linear volume -> decibels. 0 is silence. */
const toDb = (v: number): number => (v <= 0 ? -Infinity : Tone.gainToDb(v));

export function createMixer(): Mixer {
  const master = new Tone.Limiter(-1);
  master.connect(Tone.getDestination());
  const strips = new Map<string, Strip>();
  let previewVoices: ReturnType<typeof createVoices> | null = null;

  function ensure(track: Track): Strip {
    const existing = strips.get(track.id);
    if (existing && existing.type === track.type) return existing;
    if (existing) remove(track.id); // type changed: rebuild
    const channel = new Tone.Channel({ volume: toDb(track.mixer.volume) });
    channel.connect(master);
    const voices = createVoices(() => channel, [track.type]);
    const strip: Strip = { type: track.type, channel, voices, volume: track.mixer.volume, muted: false };
    strips.set(track.id, strip);
    return strip;
  }

  function remove(id: string): void {
    const s = strips.get(id);
    if (!s) return;
    s.voices.disposeAll();
    s.channel.dispose();
    strips.delete(id);
  }

  return {
    voicesFor(track) {
      return ensure(track).voices;
    },
    sync(state) {
      const tracks = state.doc.tracks;
      const ids = new Set(tracks.map((t) => t.id));
      for (const id of [...strips.keys()]) if (!ids.has(id)) remove(id);
      const audible = new Set(selectAudibleTrackIds(state));
      for (const track of tracks) {
        const s = ensure(track);
        if (s.volume !== track.mixer.volume) {
          s.volume = track.mixer.volume;
          s.channel.volume.rampTo(toDb(s.volume), VOLUME_RAMP_SECONDS);
        }
        const muted = !audible.has(track.id);
        if (s.muted !== muted) {
          s.muted = muted;
          s.channel.mute = muted; // immediate, so well inside 50 ms; the volume value is kept
        }
      }
    },
    get preview() {
      previewVoices ??= createVoices(() => master);
      return previewVoices;
    },
    channelCount: () => strips.size,
    dispose() {
      for (const id of [...strips.keys()]) remove(id);
      previewVoices?.disposeAll();
      previewVoices = null;
      master.dispose();
    },
  };
}
