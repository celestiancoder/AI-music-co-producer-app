// Bassline generator. Pure: imports only domain and theory files.
import type { NoteDraft, PitchClass, ScaleId } from '../domain/types';
import { barTicks, PPQ } from '../domain/ticks';
import { regenerate, variantForSeed, type RegenerateResult } from './progression';

export const BASS_VELOCITY = 100;
/** Lowest bass pitch. Roots land in 36..47, fifths in 43..54. */
export const BASS_LOW = 36;

/** Rhythm variants: whole note, root and fifth, eighth-note pulse. */
export const BASS_VARIANT_COUNT = 3;

export interface BasslineParams {
  key: PitchClass;
  scale: ScaleId;
  bars: number;
  seed: number;
  /** Notes of the chords track. Without notes the bass uses only the key's root and fifth. */
  chords?: readonly NoteDraft[];
  /** Optional rhythm variant. When omitted it is derived from the seed. */
  variant?: number;
}

const mod12 = (n: number): PitchClass => ((((n % 12) + 12) % 12) as PitchClass);

/**
 * Root pitch class of the chord sounding at `tick`, or null when nothing sounds.
 * The root is the sounding pitch class that has the most other sounding pitch classes
 * a third (3 or 4 semitones) or fifth (6 or 7) above it. Ties go to the lowest pitch.
 */
export const chordRootAt = (chords: readonly NoteDraft[], tick: number): PitchClass | null => {
  const sounding = chords
    .filter((n) => n.startTick <= tick && tick < n.startTick + n.durationTick)
    .sort((a, b) => a.pitch - b.pitch);
  if (sounding.length === 0) return null;
  const classes = new Set(sounding.map((n) => mod12(n.pitch)));
  let best: PitchClass | null = null;
  let bestScore = -1;
  for (const note of sounding) {
    const pc = mod12(note.pitch);
    let score = 0;
    for (const other of classes) {
      if ([3, 4, 6, 7].includes(mod12(other - pc))) score += 1;
    }
    if (score > bestScore) {
      best = pc;
      bestScore = score;
    }
  }
  return best;
};

/**
 * Semitones from the chord root up to its fifth: 6 for a diminished chord (the sounding
 * pitch classes contain root+6 and not root+7), otherwise 7.
 */
const fifthIntervalAt = (chords: readonly NoteDraft[], tick: number, rootPc: PitchClass): number => {
  const classes = new Set(
    chords.filter((n) => n.startTick <= tick && tick < n.startTick + n.durationTick).map((n) => mod12(n.pitch)),
  );
  return classes.has(mod12(rootPc + 6)) && !classes.has(mod12(rootPc + 7)) ? 6 : 7;
};

/** Rhythm variants as [offset in ticks, duration, usesFifth]. */
const eighth = PPQ / 2;
const RHYTHMS: readonly (readonly (readonly [number, number, boolean])[])[] = [
  [[0, barTicks, false]],
  [
    [0, barTicks / 2, false],
    [barTicks / 2, barTicks / 2, true],
  ],
  Array.from({ length: 8 }, (_, i): readonly [number, number, boolean] => [i * eighth, eighth, i === 6]),
];

/** Regenerate for the bassline generator: new seed, different rhythm variant. */
export const regenerateBassline = (prev: { seed: number; variant?: number }): RegenerateResult =>
  regenerate(prev, BASS_VARIANT_COUNT);

/**
 * One bass line. Beat 1 of every Bar is the root of the chord sounding in that Bar
 * (the key root when no chord sounds). Without chords only the key's root and fifth are used.
 */
export const generateBassline = (params: BasslineParams): NoteDraft[] => {
  const variant = (params.variant ?? variantForSeed(params.seed, BASS_VARIANT_COUNT)) % BASS_VARIANT_COUNT;
  const hasChords = (params.chords?.length ?? 0) > 0;
  const rhythm = RHYTHMS[variant] as (typeof RHYTHMS)[number];
  const notes: NoteDraft[] = [];
  for (let bar = 0; bar < Math.max(0, params.bars); bar++) {
    const start = bar * barTicks;
    const rootPc = hasChords
      ? (chordRootAt(params.chords as readonly NoteDraft[], start) ?? params.key)
      : params.key;
    const rootPitch = BASS_LOW + rootPc;
    const fifthInterval = hasChords
      ? fifthIntervalAt(params.chords as readonly NoteDraft[], start, rootPc)
      : 7;
    for (const [offset, duration, fifth] of rhythm) {
      notes.push({
        pitch: fifth ? rootPitch + fifthInterval : rootPitch,
        startTick: start + offset,
        durationTick: duration,
        velocity: BASS_VELOCITY,
      });
    }
  }
  return notes;
};
