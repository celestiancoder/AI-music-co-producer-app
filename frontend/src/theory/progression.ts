// Chord progression generator. Pure: imports only domain and theory files.
// Time is in ticks (480 per quarter note). One chord per Bar, whole-bar blocks around octave 4.
import type { NoteDraft, PitchClass, ScaleId } from '../domain/types';
import { barTicks } from '../domain/ticks';
import { chordPitches, diatonicTriad } from './chords';
import { createRng } from './prng';

/** Degree patterns, 0-based (0 = I or i). Every degree is valid in both major and natural minor. */
export const DEGREE_PATTERNS: Record<ScaleId, readonly (readonly number[])[]> = {
  // I V vi IV, vi IV I V, I vi IV V, I IV V IV
  major: [
    [0, 4, 5, 3],
    [5, 3, 0, 4],
    [0, 5, 3, 4],
    [0, 3, 4, 3],
  ],
  // i VI III VII, i iv v i, i VII VI VII
  natural_minor: [
    [0, 5, 2, 6],
    [0, 3, 4, 0],
    [0, 6, 5, 6],
  ],
};

/** How many inversions a chord block can use (root position, first, second). */
const INVERSIONS = 3;

export const DEFAULT_CHORD_VELOCITY = 90;

export interface ProgressionParams {
  key: PitchClass;
  scale: ScaleId;
  /** Number of Bars (integer >= 0). */
  bars: number;
  seed: number;
  /** Optional variant index. When omitted it is derived from the seed. */
  variant?: number;
}

/** Number of distinct variants for a scale: every pattern in every inversion. */
export const progressionVariantCount = (scale: ScaleId): number =>
  DEGREE_PATTERNS[scale].length * INVERSIONS;

/** Deterministic variant index (0..count-1) for a seed. */
export const variantForSeed = (seed: number, count: number): number =>
  createRng(seed).nextInt(count);

export interface RegenerateResult {
  seed: number;
  variant: number;
}

/**
 * New seed and a variant index that differs from the previous one.
 * `variantCount` must be >= 2 for the variant to change.
 */
export const regenerate = (
  prev: { seed: number; variant?: number },
  variantCount: number,
): RegenerateResult => {
  const prevVariant = prev.variant ?? variantForSeed(prev.seed, variantCount);
  return {
    seed: (prev.seed + 1) >>> 0,
    variant: (((prevVariant + 1) % variantCount) + variantCount) % variantCount,
  };
};

/** Regenerate for the progression generator of a scale. */
export const regenerateProgression = (
  prev: { seed: number; variant?: number },
  scale: ScaleId,
): RegenerateResult => regenerate(prev, progressionVariantCount(scale));

/** Move the lowest `inversion` pitches up an octave. Pitch classes stay the same. */
const invert = (pitches: number[], inversion: number): number[] => {
  const out = [...pitches];
  for (let i = 0; i < inversion; i++) {
    const low = out.shift() as number;
    out.push(low + 12);
  }
  return out;
};

/** The degrees used for each Bar for the chosen pattern, tiled or truncated to `bars`. */
export const progressionDegrees = (params: ProgressionParams): number[] => {
  const count = progressionVariantCount(params.scale);
  const variant = (params.variant ?? variantForSeed(params.seed, count)) % count;
  const pattern = DEGREE_PATTERNS[params.scale][Math.floor(variant / INVERSIONS)] as readonly number[];
  return Array.from({ length: Math.max(0, params.bars) }, (_, bar) => pattern[bar % pattern.length] as number);
};

/** One diatonic triad per Bar as a whole-bar block of 3 notes. Same inputs give identical output. */
export const generateProgression = (params: ProgressionParams): NoteDraft[] => {
  const count = progressionVariantCount(params.scale);
  const variant = (params.variant ?? variantForSeed(params.seed, count)) % count;
  const inversion = variant % INVERSIONS;
  const degrees = progressionDegrees({ ...params, variant });
  const notes: NoteDraft[] = [];
  degrees.forEach((degree, bar) => {
    const triad = diatonicTriad(params.key, params.scale, degree);
    for (const pitch of invert(chordPitches(triad), inversion)) {
      notes.push({
        pitch,
        startTick: bar * barTicks,
        durationTick: barTicks,
        velocity: DEFAULT_CHORD_VELOCITY,
      });
    }
  });
  return notes;
};
