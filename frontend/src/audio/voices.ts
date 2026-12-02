// Synth voices (Req 2.6, 2.7, 4.3). No samples: every sound is synthesized with Tone.js.
// This file never reads or writes the store. Callers pass pitch, time and velocity in.
import * as Tone from 'tone';
import type { DrumLane, TrackType } from '../domain/types';

/** A closed hat must silence the open hat within this many seconds (Req 2.7). */
export const CHOKE_MAX_SECONDS = 0.02;
/** Release time of the open hat. Kept under CHOKE_MAX_SECONDS so the choke is fast enough. */
export const OPEN_HAT_RELEASE_SECONDS = 0.01;

export const TRACK_TYPES: readonly TrackType[] = ['bass', 'chords', 'melody', 'lead', 'drums'];
export const DRUM_LANES: readonly DrumLane[] = ['kick', 'snare', 'closed_hat', 'open_hat'];

/** Which output node a voice feeds. Pitched voices use their track type; all drum lanes share 'drums'. */
export type VoiceKey = TrackType;

export interface Voices {
  /** One output node per built voice key (all keys unless only was given). */
  outputs: Partial<Record<VoiceKey, Tone.Gain>>;
  triggerNote(
    trackType: Exclude<TrackType, 'drums'>,
    pitch: number,
    durationSeconds: number,
    time: number,
    velocity: number,
  ): void;
  triggerDrum(lane: DrumLane, time: number, velocity: number): void;
  disposeAll(): void;
}

/** Held-note voice used for click previews (Req 3.9, 3.10). Separate from Voices so existing fakes stay valid. */
export interface PreviewVoices {
  attackNote(trackType: Exclude<TrackType, 'drums'>, pitch: number, time: number, velocity: number): void;
  releaseNote(trackType: Exclude<TrackType, 'drums'>, pitch: number, time: number): void;
}

const midiToHz = (pitch: number): number => 440 * Math.pow(2, (pitch - 69) / 12);
/** Domain velocity is 1..127. Tone wants 0..1. */
const toGain = (velocity: number): number => Math.min(1, Math.max(0, velocity / 127));

type PitchedType = Exclude<TrackType, 'drums'>;

/** Local preset shape. Assignable to the partial Synth options that PolySynth accepts. */
interface PitchedPreset {
  oscillator: { type: 'triangle' | 'square' | 'sawtooth' };
  envelope: { attack: number; decay: number; sustain: number; release: number };
}

const PITCHED_PRESETS: Record<PitchedType, PitchedPreset> = {
  bass: {
    oscillator: { type: 'triangle' },
    envelope: { attack: 0.01, decay: 0.2, sustain: 0.7, release: 0.1 },
  },
  chords: {
    oscillator: { type: 'triangle' },
    envelope: { attack: 0.02, decay: 0.3, sustain: 0.5, release: 0.4 },
  },
  melody: {
    oscillator: { type: 'square' },
    envelope: { attack: 0.01, decay: 0.15, sustain: 0.4, release: 0.2 },
  },
  lead: {
    oscillator: { type: 'sawtooth' },
    envelope: { attack: 0.01, decay: 0.2, sustain: 0.5, release: 0.25 },
  },
};

/**
 * Builds voices for the track types in `only` (all types by default). `destinationFor(key)` may
 * return a node to connect the voice output to. When it is omitted or returns undefined, the
 * output stays unconnected so the caller can attach it later with `outputs[key]?.connect(...)`.
 * The mixer builds one small set per Track (`only: [track.type]`) so each Track has its own gain stage.
 */
export function createVoices(
  destinationFor?: (key: VoiceKey) => Tone.InputNode | undefined,
  only: readonly TrackType[] = TRACK_TYPES,
): Voices & PreviewVoices {
  const outputs: Partial<Record<VoiceKey, Tone.Gain>> = {};
  for (const key of only) {
    const out = new Tone.Gain(1);
    outputs[key] = out;
    const dest = destinationFor?.(key);
    if (dest) out.connect(dest);
  }

  const pitched: Partial<Record<PitchedType, Tone.PolySynth>> = {};
  (Object.keys(PITCHED_PRESETS) as PitchedType[]).forEach((type) => {
    const out = outputs[type];
    if (!out) return;
    const synth = new Tone.PolySynth(Tone.Synth, PITCHED_PRESETS[type]);
    synth.connect(out);
    pitched[type] = synth;
  });

  const drumNodes: Tone.ToneAudioNode[] = [];
  let kick: Tone.MembraneSynth | undefined;
  let snare: Tone.NoiseSynth | undefined;
  let closedHat: Tone.NoiseSynth | undefined;
  let openHat: Tone.NoiseSynth | undefined;
  const drumsOut = outputs.drums;
  if (drumsOut) {
    kick = new Tone.MembraneSynth({
      pitchDecay: 0.05,
      octaves: 6,
      envelope: { attack: 0.001, decay: 0.3, sustain: 0, release: 0.1 },
    });
    snare = new Tone.NoiseSynth({
      noise: { type: 'white' },
      envelope: { attack: 0.001, decay: 0.15, sustain: 0, release: 0.05 },
    });
    const hatFilter = new Tone.Filter(7000, 'highpass');
    closedHat = new Tone.NoiseSynth({
      noise: { type: 'white' },
      envelope: { attack: 0.001, decay: 0.05, sustain: 0, release: 0.01 },
    });
    // Dedicated mono voice: one synth means only one open hat can sound at a time.
    // Sustain above 0 so triggerRelease(t) has something to cut short.
    openHat = new Tone.NoiseSynth({
      noise: { type: 'white' },
      envelope: { attack: 0.001, decay: 0.3, sustain: 0.3, release: OPEN_HAT_RELEASE_SECONDS },
    });
    kick.connect(drumsOut);
    snare.connect(drumsOut);
    closedHat.connect(hatFilter);
    openHat.connect(hatFilter);
    hatFilter.connect(drumsOut);
    drumNodes.push(kick, snare, closedHat, openHat, hatFilter);
  }

  const OPEN_HAT_LENGTH_SECONDS = 0.3;

  return {
    outputs,
    triggerNote(trackType, pitch, durationSeconds, time, velocity) {
      pitched[trackType]?.triggerAttackRelease(midiToHz(pitch), durationSeconds, time, toGain(velocity));
    },
    attackNote(trackType, pitch, time, velocity) {
      pitched[trackType]?.triggerAttack(midiToHz(pitch), time, toGain(velocity));
    },
    releaseNote(trackType, pitch, time) {
      pitched[trackType]?.triggerRelease(midiToHz(pitch), time);
    },
    triggerDrum(lane, time, velocity) {
      if (!kick || !snare || !closedHat || !openHat) return;
      const v = toGain(velocity);
      switch (lane) {
        case 'kick':
          kick.triggerAttackRelease('C1', 0.1, time, v);
          break;
        case 'snare':
          snare.triggerAttackRelease(0.1, time, v);
          break;
        case 'closed_hat':
          // Choke first, so the open hat is released at the same instant the closed hat starts.
          openHat.triggerRelease(time);
          closedHat.triggerAttackRelease(0.03, time, v);
          break;
        case 'open_hat':
          openHat.triggerAttackRelease(OPEN_HAT_LENGTH_SECONDS, time, v);
          break;
      }
    },
    disposeAll() {
      Object.values(pitched).forEach((s) => s.dispose());
      drumNodes.forEach((n) => n.dispose());
      Object.values(outputs).forEach((o) => o.dispose());
    },
  };
}
