import { describe, expect, it } from 'vitest';
import { chordPitches, diatonicTriad, diatonicTriads } from './chords';
import { isInScale } from './scales';
import type { PitchClass, ScaleId } from '../domain/types';

const KEYS: PitchClass[] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const SCALES: ScaleId[] = ['major', 'natural_minor'];

describe('diatonicTriads', () => {
  it('C major gives C Dm Em F G Am Bdim', () => {
    expect(diatonicTriads(0, 'major').map((t) => t.name)).toEqual(['C', 'Dm', 'Em', 'F', 'G', 'Am', 'Bdim']);
  });

  it('A natural minor gives Am Bdim C Dm Em F G', () => {
    expect(diatonicTriads(9, 'natural_minor').map((t) => t.name)).toEqual([
      'Am', 'Bdim', 'C', 'Dm', 'Em', 'F', 'G',
    ]);
  });

  it('C major tones are correct pitch classes', () => {
    expect(diatonicTriad(0, 'major', 0).tones).toEqual([0, 4, 7]);
    expect(diatonicTriad(0, 'major', 6).tones).toEqual([11, 2, 5]);
    expect(diatonicTriad(0, 'major', 6).quality).toBe('diminished');
  });

  it('uses sharp names for black-key roots', () => {
    expect(diatonicTriad(6, 'major', 0).name).toBe('F#');
    expect(diatonicTriad(6, 'major', 1).name).toBe('G#m');
  });

  it('rejects a degree outside 0..6', () => {
    expect(() => diatonicTriad(0, 'major', 7)).toThrow(RangeError);
  });

  // Chord tones always belong to the scale, for every key and scale.
  it.each(SCALES)('all chord tones are in the scale for all 12 keys (%s)', (scale) => {
    for (const key of KEYS) {
      const triads = diatonicTriads(key, scale);
      expect(triads).toHaveLength(7);
      for (const t of triads) {
        for (const pc of t.tones) expect(isInScale(pc, key, scale)).toBe(true);
      }
    }
  });
});

describe('chordPitches', () => {
  it('builds C major around octave 4', () => {
    expect(chordPitches(diatonicTriad(0, 'major', 0))).toEqual([60, 64, 67]);
  });

  it('stacks upward from the root, even when the fifth wraps past B', () => {
    expect(chordPitches(diatonicTriad(0, 'major', 6))).toEqual([71, 74, 77]);
  });

  it('shifts by whole octaves', () => {
    expect(chordPitches(diatonicTriad(0, 'major', 0), -1)).toEqual([48, 52, 55]);
  });
});
