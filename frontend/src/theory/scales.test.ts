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
