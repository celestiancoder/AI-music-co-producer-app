import { describe, expect, it } from 'vitest';
import { chordPitches, diatonicTriad, diatonicTriads, type ChordQuality } from './chords';
import { DEGREE_PATTERNS, generateProgression, progressionDegrees } from './progression';
import { isInScale } from './scales';
import { barTicks } from '../domain/ticks';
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

// Example companions to Property 7: chord construction.
// Requirements 6.1, 6.2, 6.7, 18.1, 18.13.
const I_V_VI_IV = [0, 4, 5, 3];
const names = (key: PitchClass, scale: ScaleId, degrees: readonly number[]): string[] =>
  degrees.map((d) => diatonicTriad(key, scale, d).name);
const pitchesInBar = (notes: { pitch: number; startTick: number }[], bar: number): number[] =>
  notes
    .filter((n) => n.startTick === bar * barTicks)
    .map((n) => n.pitch)
    .sort((a, b) => a - b);

describe('Property 7 examples: common progressions', () => {
  it('I–V–vi–IV is the first major pattern and i–VI–III–VII the first minor pattern', () => {
    expect(DEGREE_PATTERNS.major[0]).toEqual(I_V_VI_IV);
    expect(DEGREE_PATTERNS.natural_minor[0]).toEqual([0, 5, 2, 6]);
  });

  it.each([
    { label: 'C', key: 0 as PitchClass, expected: ['C', 'G', 'Am', 'F'] },
    { label: 'G', key: 7 as PitchClass, expected: ['G', 'D', 'Em', 'C'] },
    { label: 'D', key: 2 as PitchClass, expected: ['D', 'A', 'Bm', 'G'] },
    { label: 'F#', key: 6 as PitchClass, expected: ['F#', 'C#', 'D#m', 'B'] },
  ])('I–V–vi–IV in $label major is $expected', ({ key, expected }) => {
    expect(names(key, 'major', I_V_VI_IV)).toEqual(expected);
  });

  it.each([
    { label: 'A', key: 9 as PitchClass, expected: ['Am', 'F', 'C', 'G'] },
    { label: 'E', key: 4 as PitchClass, expected: ['Em', 'C', 'G', 'D'] },
  ])('i–VI–III–VII in $label minor is $expected', ({ key, expected }) => {
    expect(names(key, 'natural_minor', [0, 5, 2, 6])).toEqual(expected);
  });

  it('generated I–V–vi–IV in G major holds G, D, Em, C as root-position blocks at octave 4', () => {
    const notes = generateProgression({ key: 7, scale: 'major', bars: 4, seed: 1, variant: 0 });
    expect([0, 1, 2, 3].map((bar) => pitchesInBar(notes, bar))).toEqual([
      [67, 71, 74], // G B D
      [62, 66, 69], // D F# A
      [64, 67, 71], // E G B
      [60, 64, 67], // C E G
    ]);
  });

  it('the pattern repeats for longer loops and is cut short for shorter ones', () => {
    const base = { key: 0 as PitchClass, scale: 'major' as ScaleId, seed: 1, variant: 0 };
    expect(names(0, 'major', progressionDegrees({ ...base, bars: 6 }))).toEqual(['C', 'G', 'Am', 'F', 'C', 'G']);
    expect(names(0, 'major', progressionDegrees({ ...base, bars: 3 }))).toEqual(['C', 'G', 'Am']);
  });
});

describe('Property 7 examples: triad qualities and diminished chords', () => {
  const MAJOR_QUALITIES: ChordQuality[] = ['major', 'minor', 'minor', 'major', 'major', 'minor', 'diminished'];
  const MINOR_QUALITIES: ChordQuality[] = ['minor', 'diminished', 'major', 'minor', 'minor', 'major', 'major'];

  it.each([
    { scale: 'major' as ScaleId, expected: MAJOR_QUALITIES },
    { scale: 'natural_minor' as ScaleId, expected: MINOR_QUALITIES },
  ])('every key of $scale has the same quality pattern by degree', ({ scale, expected }) => {
    for (const key of KEYS) {
      expect(diatonicTriads(key, scale).map((t) => t.quality), `key ${key}`).toEqual(expected);
    }
  });

  it.each([
    { label: 'vii° of C major', key: 0 as PitchClass, scale: 'major' as ScaleId, degree: 6, name: 'Bdim', tones: [11, 2, 5] },
    { label: 'vii° of G major', key: 7 as PitchClass, scale: 'major' as ScaleId, degree: 6, name: 'F#dim', tones: [6, 9, 0] },
    { label: 'vii° of Eb major', key: 3 as PitchClass, scale: 'major' as ScaleId, degree: 6, name: 'Ddim', tones: [2, 5, 8] },
    { label: 'ii° of A minor', key: 9 as PitchClass, scale: 'natural_minor' as ScaleId, degree: 1, name: 'Bdim', tones: [11, 2, 5] },
    { label: 'ii° of C minor', key: 0 as PitchClass, scale: 'natural_minor' as ScaleId, degree: 1, name: 'Ddim', tones: [2, 5, 8] },
  ])('$label is $name', ({ key, scale, degree, name, tones }) => {
    const t = diatonicTriad(key, scale, degree);
    expect(t.name).toBe(name);
    expect(t.quality).toBe('diminished');
    expect(t.tones).toEqual(tones);
  });

  it('major, minor and diminished triads stack the right thirds (semitones between notes)', () => {
    const gaps = (pitches: number[]): number[] => pitches.slice(1).map((p, i) => p - (pitches[i] as number));
    expect(gaps(chordPitches(diatonicTriad(0, 'major', 0)))).toEqual([4, 3]); // C: 60 64 67
    expect(gaps(chordPitches(diatonicTriad(0, 'major', 5)))).toEqual([3, 4]); // Am: 69 72 76
    expect(gaps(chordPitches(diatonicTriad(0, 'major', 6)))).toEqual([3, 3]); // Bdim: 71 74 77
  });

  it('root-position chords have their root in octave 4 (MIDI 60..71) and fit within a fifth', () => {
    for (const scale of SCALES) {
      for (const key of KEYS) {
        for (const t of diatonicTriads(key, scale)) {
          const [root = -1, third = -1, fifth = -1] = chordPitches(t);
          expect(root, t.name).toBeGreaterThanOrEqual(60);
          expect(root, t.name).toBeLessThanOrEqual(71);
          expect(root % 12, t.name).toBe(t.root);
          expect(third, t.name).toBeGreaterThan(root);
          expect(fifth, t.name).toBeGreaterThan(third);
          expect(fifth - root, t.name).toBeLessThanOrEqual(7);
        }
      }
    }
  });
});
