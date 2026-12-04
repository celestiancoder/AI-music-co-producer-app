import { describe, expect, it } from 'vitest';
import { isInScale, SCALE_INTERVALS } from './scales';
import type { PitchClass, ScaleId } from '../domain/types';

const KEYS: PitchClass[] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const SCALES: ScaleId[] = ['major', 'natural_minor'];
const inScalePitchClasses = (key: PitchClass, scale: ScaleId): number[] => {
  const out: number[] = [];
  for (let pc = 0; pc < 12; pc++) if (isInScale(60 + pc, key, scale)) out.push(pc);
  return out;
};

describe('isInScale', () => {
  it('C major is C D E F G A B', () => {
    expect(inScalePitchClasses(0, 'major')).toEqual([0, 2, 4, 5, 7, 9, 11]);
  });

  it('A natural minor uses the same notes as C major', () => {
    expect(inScalePitchClasses(9, 'natural_minor')).toEqual([0, 2, 4, 5, 7, 9, 11]);
  });

  it('C natural minor is C D Eb F G Ab Bb', () => {
    expect(inScalePitchClasses(0, 'natural_minor')).toEqual([0, 2, 3, 5, 7, 8, 10]);
  });

  it.each(SCALES)('every key has 7 notes, including its root, in %s', (scale) => {
    for (const key of KEYS) {
      expect(inScalePitchClasses(key, scale)).toHaveLength(7);
      expect(isInScale(key, key, scale)).toBe(true);
      // Every pitch in 0..127 agrees with the interval table.
      for (let pitch = 0; pitch <= 127; pitch++) {
        const expected = SCALE_INTERVALS[scale].includes((pitch - key + 120) % 12);
        expect(isInScale(pitch, key, scale)).toBe(expected);
      }
    }
  });

  it('gives the same answer one octave apart', () => {
    expect(isInScale(1, 3, 'major')).toBe(isInScale(13, 3, 'major'));
  });
});

// Example companions to Property 7 (scale, chord and diatonic checks are merged there).
// Requirements 6.1, 18.1, 18.13.
describe('Property 7 examples: scale membership with white and black keys', () => {
  const WHITE_KEYS = [60, 62, 64, 65, 67, 69, 71]; // C D E F G A B in octave 4
  const BLACK_KEYS = [61, 63, 66, 68, 70]; // C# D# F# G# A# in octave 4

  it.each([
    { label: 'C major', key: 0 as PitchClass, scale: 'major' as ScaleId },
    { label: 'A natural minor', key: 9 as PitchClass, scale: 'natural_minor' as ScaleId },
  ])('$label contains every white key and no black key', ({ key, scale }) => {
    for (const p of WHITE_KEYS) expect(isInScale(p, key, scale), `pitch ${p}`).toBe(true);
    for (const p of BLACK_KEYS) expect(isInScale(p, key, scale), `pitch ${p}`).toBe(false);
  });

  it('F# major uses all five black keys plus B and F (written E#)', () => {
    expect(inScalePitchClasses(6, 'major')).toEqual([1, 3, 5, 6, 8, 10, 11]);
    for (const p of BLACK_KEYS) expect(isInScale(p, 6, 'major'), `pitch ${p}`).toBe(true);
    expect(isInScale(60, 6, 'major')).toBe(false); // C
    expect(isInScale(65, 6, 'major')).toBe(true); // F
  });

  it('relative keys with black keys share notes: Eb major = C minor, Db major = Bb minor', () => {
    expect(inScalePitchClasses(3, 'major')).toEqual([0, 2, 3, 5, 7, 8, 10]);
    expect(inScalePitchClasses(0, 'natural_minor')).toEqual([0, 2, 3, 5, 7, 8, 10]);
    expect(inScalePitchClasses(1, 'major')).toEqual([0, 1, 3, 5, 6, 8, 10]);
    expect(inScalePitchClasses(10, 'natural_minor')).toEqual([0, 1, 3, 5, 6, 8, 10]);
  });

  it('D major: C# is in, C is out, and the B just below the root counts', () => {
    expect(isInScale(61, 2, 'major')).toBe(true);
    expect(isInScale(60, 2, 'major')).toBe(false);
    expect(isInScale(59, 2, 'major')).toBe(true);
  });

  it('works at the edges of the MIDI range and below 0', () => {
    expect(isInScale(0, 0, 'major')).toBe(true); // C
    expect(isInScale(127, 0, 'major')).toBe(true); // G
    expect(isInScale(126, 0, 'major')).toBe(false); // F#
    expect(isInScale(-1, 0, 'major')).toBe(true); // B
    expect(isInScale(-2, 0, 'major')).toBe(false); // A#
  });
});
