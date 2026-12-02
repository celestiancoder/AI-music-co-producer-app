import { describe, expect, it } from 'vitest';
import type { Note, PitchClass, ScaleId } from '../domain/types';
import { detectChordsPerBar } from './detect';
import { loadVectors } from '../test/vectors';
import { createRng } from './prng';
import { isInScale } from './scales';
import { diatonicTriad } from './chords';
import { generateProgression } from './progression';
import { generateBassline } from './bass';

// Property 28: TypeScript and Python agree on shared test vectors (TypeScript side).
// Validates: Requirements 9.11.

interface KeyScale {
  key: PitchClass;
  scale: ScaleId;
}

describe('Property 28: shared vectors (TypeScript side)', () => {
  it('Property 28: prng.json first 20 outputs match createRng', () => {
    const vectors = loadVectors<{ seed: number; count: number }, number[]>('prng');
    expect(vectors.length).toBeGreaterThanOrEqual(5);
    for (const v of vectors) {
      const rng = createRng(v.input.seed);
      const actual = Array.from({ length: v.input.count }, () => rng.next());
      expect(actual, v.name).toEqual(v.expected);
    }
  });

  it('Property 28: in_scale.json matches isInScale for every pitch 0..127', () => {
    const vectors = loadVectors<
      KeyScale & { pitch?: number },
      boolean | { pitchClasses: number[] }
    >('in_scale');
    let classVectors = 0;
    for (const v of vectors) {
      const { key, scale, pitch } = v.input;
      if (pitch !== undefined) {
        expect(isInScale(pitch, key, scale), v.name).toBe(v.expected);
      } else {
        classVectors += 1;
        const expected = (v.expected as { pitchClasses: number[] }).pitchClasses;
        for (let p = 0; p <= 127; p++) {
          expect(isInScale(p, key, scale), `${v.name} pitch ${p}`).toBe(expected.includes(p % 12));
        }
      }
    }
    expect(classVectors).toBe(24);
  });

  it('Property 28: chords.json matches diatonicTriad for all keys, scales and degrees', () => {
    const vectors = loadVectors<
      KeyScale & { degree: number },
      { root: number; quality: string; tones: number[]; name: string }
    >('chords');
    expect(vectors).toHaveLength(12 * 2 * 7);
    for (const v of vectors) {
      const t = diatonicTriad(v.input.key, v.input.scale, v.input.degree);
      expect({ root: t.root, quality: t.quality, tones: t.tones, name: t.name }, v.name).toEqual(
        v.expected,
      );
    }
  });

  it('Property 28: detect.json matches detectChordsPerBar', () => {
    const vectors = loadVectors<
      KeyScale & { bars: number; notes: Note[] },
      string[][]
    >('detect');
    expect(vectors.length).toBeGreaterThanOrEqual(6);
    for (const v of vectors) {
      const { notes, bars, key, scale } = v.input;
      expect(detectChordsPerBar(notes, bars, key, scale), v.name).toEqual(v.expected);
    }
  });

  it('Property 28: progression.json matches generateProgression', () => {
    const vectors = loadVectors<
      KeyScale & { bars: number; seed: number; variant: number },
      unknown
    >('progression');
    expect(vectors.length).toBeGreaterThan(0);
    for (const v of vectors) {
      expect(v.required, v.name).toBe(false);
      expect(generateProgression(v.input), v.name).toEqual(v.expected);
    }
  });

  it('Property 28: bass.json matches generateBassline', () => {
    const vectors = loadVectors<
      KeyScale & { bars: number; seed: number; variant: number },
      unknown
    >('bass');
    expect(vectors.length).toBeGreaterThan(0);
    for (const v of vectors) {
      expect(v.required, v.name).toBe(false);
      expect(generateBassline(v.input), v.name).toEqual(v.expected);
    }
  });
});
