// Diatonic triads built from scale degrees. Pure: imports only domain types and scales.
import type { PitchClass, ScaleId } from '../domain/types';
import { SCALE_INTERVALS } from './scales';

export type ChordQuality = 'major' | 'minor' | 'diminished';

export interface Triad {
  /** 0-based scale degree (0 = I, 6 = vii). */
  degree: number;
  root: PitchClass;
  quality: ChordQuality;
  /** Root, third and fifth as pitch classes. */
  tones: [PitchClass, PitchClass, PitchClass];
  /** For example 'C', 'Am', 'Bdim', 'F#m'. */
  name: string;
}

export const PITCH_CLASS_NAMES = [
  'C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B',
] as const;

/** MIDI note of C in octave 4 (middle C). */
export const OCTAVE_4_C = 60;

const mod12 = (n: number): PitchClass => ((((n % 12) + 12) % 12) as PitchClass);

/** Semitones from the root to the chord's third and fifth, stacked in thirds along the scale. */
const triadIntervals = (scale: ScaleId, degree: number): [number, number] => {
  const s = SCALE_INTERVALS[scale];
  const at = (d: number): number => (s[d % 7] as number) + (d >= 7 ? 12 : 0);
  const root = at(degree);
  return [at(degree + 2) - root, at(degree + 4) - root];
};

const qualityOf = (third: number, fifth: number): ChordQuality => {
  if (third === 3 && fifth === 6) return 'diminished';
  return third === 3 ? 'minor' : 'major';
};

const SUFFIX: Record<ChordQuality, string> = { major: '', minor: 'm', diminished: 'dim' };

/** The triad on a scale degree (0..6) of the key and scale. */
export const diatonicTriad = (key: PitchClass, scale: ScaleId, degree: number): Triad => {
  if (!Number.isInteger(degree) || degree < 0 || degree > 6) {
    throw new RangeError('degree must be an integer from 0 to 6');
  }
  const offset = SCALE_INTERVALS[scale][degree] as number;
  const [third, fifth] = triadIntervals(scale, degree);
  const root = mod12(key + offset);
  const quality = qualityOf(third, fifth);
  return {
    degree,
    root,
    quality,
    tones: [root, mod12(root + third), mod12(root + fifth)],
    name: `${PITCH_CLASS_NAMES[root]}${SUFFIX[quality]}`,
  };
};

/** All 7 diatonic triads of the key and scale, in degree order. */
export const diatonicTriads = (key: PitchClass, scale: ScaleId): Triad[] =>
  [0, 1, 2, 3, 4, 5, 6].map((d) => diatonicTriad(key, scale, d));

/**
 * MIDI pitches of the triad with its root in octave 4 (60..71), third and fifth stacked above it.
 * `octaveShift` moves the whole chord by whole octaves.
 */
export const chordPitches = (triad: Triad, octaveShift = 0): number[] => {
  const root = OCTAVE_4_C + triad.root + 12 * octaveShift;
  const [, third, fifth] = triad.tones;
  return [root, root + mod12(third - triad.root), root + mod12(fifth - triad.root)];
};
