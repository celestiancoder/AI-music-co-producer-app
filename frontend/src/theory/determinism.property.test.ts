// Property 9: Generators are deterministic and regenerate changes the result.
// **Validates: Requirements 6.8, 6.9, 18.1**
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { PitchClass, ScaleId } from '../domain/types';
import { barTicks } from '../domain/ticks';
import { BASS_VARIANT_COUNT, generateBassline, regenerateBassline } from './bass';
import { diatonicTriad } from './chords';
import { createRng } from './prng';
import {
  generateProgression,
  progressionDegrees,
  progressionVariantCount,
  regenerateProgression,
  variantForSeed,
} from './progression';
import { isInScale } from './scales';

const NUM_RUNS = 200;
const keyArb = fc.integer({ min: 0, max: 11 }).map((k) => k as PitchClass);
const scaleArb = fc.constantFrom<ScaleId>('major', 'natural_minor');
const barsArb = fc.integer({ min: 1, max: 32 });
const seedArb = fc.integer({ min: 0, max: 0xffffffff });
const baseArb = fc.record({ key: keyArb, scale: scaleArb, bars: barsArb, seed: seedArb });

const serialize = (v: unknown): string => JSON.stringify(v);

describe('Property 9: PRNG determinism', () => {
  it('createRng(seed) yields identical sequences for the same seed', () => {
    fc.assert(
      fc.property(seedArb, (seed) => {
        const a = createRng(seed);
        const b = createRng(seed);
        for (let i = 0; i < 20; i++) expect(a.next()).toBe(b.next());
      }),
      { numRuns: NUM_RUNS },
    );
  });
});

describe('Property 9: generateProgression determinism and regenerate', () => {
  it('same params give deeply identical output, also after other calls in between', () => {
    fc.assert(
      fc.property(baseArb, baseArb, fc.option(fc.integer({ min: 0, max: 40 }), { nil: undefined }), (p, other, variant) => {
        const params = { ...p, variant };
        const first = generateProgression(params);
        const second = generateProgression(params);
        generateProgression(other);
        generateBassline(other);
        const third = generateProgression({ ...params });
        expect(second).toEqual(first);
        expect(third).toEqual(first);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it('regenerate changes seed, variant and output while keeping structure', () => {
    fc.assert(
      fc.property(baseArb, (p) => {
        const count = progressionVariantCount(p.scale);
        const prevVariant = variantForSeed(p.seed, count);
        const prev = generateProgression(p);
        const next = regenerateProgression({ seed: p.seed }, p.scale);
        expect(next.seed).not.toBe(p.seed);
        expect(next.variant).not.toBe(prevVariant);
        const out = generateProgression({ ...p, seed: next.seed, variant: next.variant });
        expect(serialize(out)).not.toBe(serialize(prev));
        expect(out.every((n) => isInScale(n.pitch, p.key, p.scale))).toBe(true);
        expect(out).toHaveLength(p.bars * 3);
        for (let bar = 0; bar < p.bars; bar++) {
          const inBar = out.filter((n) => n.startTick === bar * barTicks && n.durationTick === barTicks);
          expect(inBar).toHaveLength(3);
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it('regenerate with an explicit previous variant changes the variant and output', () => {
    fc.assert(
      fc.property(baseArb, fc.integer({ min: 0, max: 11 }), (p, v) => {
        const prevVariant = v % progressionVariantCount(p.scale);
        const prev = generateProgression({ ...p, variant: prevVariant });
        const next = regenerateProgression({ seed: p.seed, variant: prevVariant }, p.scale);
        expect(next.seed).not.toBe(p.seed);
        expect(next.variant).not.toBe(prevVariant);
        const out = generateProgression({ ...p, seed: next.seed, variant: next.variant });
        expect(serialize(out)).not.toBe(serialize(prev));
      }),
      { numRuns: NUM_RUNS },
    );
  });
});

describe('Property 9: generateBassline determinism and regenerate', () => {
  it('same params (with and without chords) give deeply identical output', () => {
    fc.assert(
      fc.property(baseArb, baseArb, fc.boolean(), (p, other, withChords) => {
        const chords = withChords ? generateProgression(p) : undefined;
        const params = { ...p, chords };
        const first = generateBassline(params);
        const second = generateBassline(params);
        generateProgression(other);
        generateBassline(other);
        const third = generateBassline({ ...params });
        expect(second).toEqual(first);
        expect(third).toEqual(first);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it('regenerate changes seed, variant and output while keeping structure (with chords)', () => {
    fc.assert(
      fc.property(baseArb, (p) => {
        const chords = generateProgression(p);
        const prevVariant = variantForSeed(p.seed, BASS_VARIANT_COUNT);
        const prev = generateBassline({ ...p, chords });
        const next = regenerateBassline({ seed: p.seed });
        expect(next.seed).not.toBe(p.seed);
        expect(next.variant).not.toBe(prevVariant);
        const out = generateBassline({ ...p, seed: next.seed, variant: next.variant, chords });
        expect(serialize(out)).not.toBe(serialize(prev));
        const degrees = progressionDegrees(p);
        const progVariant = variantForSeed(p.seed, progressionVariantCount(p.scale));
        const expectedDegrees = progressionDegrees({ ...p, variant: progVariant });
        expect(degrees).toEqual(expectedDegrees);
        for (let bar = 0; bar < p.bars; bar++) {
          const first = out.find((n) => n.startTick === bar * barTicks);
          const root = diatonicTriad(p.key, p.scale, degrees[bar] as number).root;
          expect(first).toBeDefined();
          expect((first as { pitch: number }).pitch % 12).toBe(root);
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it('regenerate changes seed, variant and output; only root/fifth of the key (no chords)', () => {
    fc.assert(
      fc.property(baseArb, (p) => {
        const prevVariant = variantForSeed(p.seed, BASS_VARIANT_COUNT);
        const prev = generateBassline(p);
        const next = regenerateBassline({ seed: p.seed });
        expect(next.seed).not.toBe(p.seed);
        expect(next.variant).not.toBe(prevVariant);
        const out = generateBassline({ ...p, seed: next.seed, variant: next.variant });
        expect(serialize(out)).not.toBe(serialize(prev));
        const allowed = new Set([p.key, (p.key + 7) % 12]);
        expect(out.every((n) => allowed.has(n.pitch % 12))).toBe(true);
        for (let bar = 0; bar < p.bars; bar++) {
          const first = out.find((n) => n.startTick === bar * barTicks);
          expect((first as { pitch: number }).pitch % 12).toBe(p.key);
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
