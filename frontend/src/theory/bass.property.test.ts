// Feature: ai-music-co-producer, Property 8: Bassline follows chord roots, or root and fifth without chords
// **Validates: Requirements 6.3, 6.4**
//
// The expected values come from a small model written in this file from the design text:
// the scale tables, triads stacked in scale thirds (degrees d, d+2, d+4), 1920 ticks per Bar and
// roots placed in MIDI 36 to 47. It does not use the generator's helpers (chordRootAt, BASS_LOW,
// diatonicTriad, isInScale, barTicks), so a bug shared by the generator and its helpers still fails.
import fc from 'fast-check';
import { describe, it } from 'vitest';
import type { NoteDraft, PitchClass, ScaleId } from '../domain/types';
import { generateBassline } from './bass';

const NUM_RUNS = 150;
const TICKS_PER_BAR = 4 * 480;
/** Design: "place the root in MIDI 36 to 47". MIDI 36 is a C, so each pitch class has one pitch there. */
const ROOT_LOW = 36;
const KEYS = Array.from({ length: 12 }, (_, k) => k as PitchClass);
const SCALES: readonly ScaleId[] = ['major', 'natural_minor'];

const STEPS: Record<ScaleId, readonly number[]> = {
  major: [0, 2, 4, 5, 7, 9, 11],
  natural_minor: [0, 2, 3, 5, 7, 8, 10],
};

const mod12 = (n: number): number => ((n % 12) + 12) % 12;
const inScale = (pitch: number, key: number, scale: ScaleId): boolean =>
  STEPS[scale].includes(mod12(pitch - key));
/** Semitones from the key note up to scale degree `d` (0-based; past 6 adds octaves). */
const degreeSemis = (scale: ScaleId, d: number): number =>
  (STEPS[scale][d % 7] as number) + 12 * Math.floor(d / 7);

/** Pitch classes the bass may use in one Bar. */
interface Harmony {
  root: number;
  fifth: number;
}

interface ChordSpec {
  degree: number;
  inversion: number;
  octave: number;
}

/** Root and fifth of the diatonic triad on `degree` (the fifth is degree + 4, so 6 semitones for a diminished chord). */
const triadHarmony = (key: number, scale: ScaleId, degree: number): Harmony => ({
  root: mod12(key + degreeSemis(scale, degree)),
  fifth: mod12(key + degreeSemis(scale, degree + 4)),
});

/** A whole-Bar block chord in octave 3 or 4, in root position or an inversion. */
const voiceChord = (key: number, scale: ScaleId, spec: ChordSpec, bar: number): NoteDraft[] => {
  const base = 48 + 12 * spec.octave + key;
  return [0, 2, 4]
    .map((step) => base + degreeSemis(scale, spec.degree + step))
    .map((pitch, i) => (i < spec.inversion ? pitch + 12 : pitch))
    .map((pitch) => ({ pitch, startTick: bar * TICKS_PER_BAR, durationTick: TICKS_PER_BAR, velocity: 90 }));
};

/**
 * Every rule the bassline breaks, as readable strings (empty when it passes).
 * Per Bar: notes use only that Bar's root or fifth, roots sit in MIDI 36..47 and fifths sit in the
 * octave above that root. Every note is in scale and inside the loop. With `rootOnBeatOne` every Bar
 * also starts with its root on beat 1.
 */
const violations = (
  bass: readonly NoteDraft[],
  key: number,
  scale: ScaleId,
  bars: number,
  harmonyOf: (bar: number) => Harmony,
  rootOnBeatOne: boolean,
): string[] => {
  const out: string[] = [];
  const loopEnd = bars * TICKS_PER_BAR;
  const byBar: NoteDraft[][] = Array.from({ length: bars }, () => []);
  for (const n of bass) {
    const where = `note ${JSON.stringify(n)}`;
    if (![n.pitch, n.startTick, n.durationTick].every(Number.isInteger)) out.push(`${where}: not whole numbers`);
    if (n.startTick < 0 || n.durationTick < 1 || n.startTick + n.durationTick > loopEnd) {
      out.push(`${where}: outside the loop of ${loopEnd} ticks`);
    }
    if (!inScale(n.pitch, key, scale)) out.push(`${where}: not in ${key} ${scale}`);
    byBar[Math.floor(n.startTick / TICKS_PER_BAR)]?.push(n);
  }
  byBar.forEach((notes, bar) => {
    const { root, fifth } = harmonyOf(bar);
    const rootPitch = ROOT_LOW + root;
    const fifthPitch = rootPitch + mod12(fifth - root);
    if (rootOnBeatOne) {
      const earliest = Math.min(...notes.map((n) => n.startTick));
      if (notes.length === 0) out.push(`bar ${bar}: no notes`);
      else if (earliest !== bar * TICKS_PER_BAR) out.push(`bar ${bar}: first note starts at ${earliest}, not beat 1`);
      for (const n of notes.filter((m) => m.startTick === earliest)) {
        if (mod12(n.pitch) !== root) out.push(`bar ${bar}: first note ${n.pitch} is not the root ${root}`);
      }
    }
    for (const n of notes) {
      const pc = mod12(n.pitch);
      if (pc !== root && pc !== fifth) {
        out.push(`bar ${bar}: pitch ${n.pitch} is neither the root ${root} nor the fifth ${fifth}`);
      } else if (n.pitch !== (pc === root ? rootPitch : fifthPitch)) {
        out.push(`bar ${bar}: pitch ${n.pitch} is outside the bass register (root ${rootPitch}, fifth ${fifthPitch})`);
      }
    }
  });
  return out;
};

const fail = (key: number, scale: ScaleId, problems: string[]): never => {
  throw new Error(`key ${key} ${scale}: ${problems.slice(0, 4).join('; ')}`);
};

const seedArb = fc.integer({ min: 0, max: 0xffffffff });
const variantArb = fc.option(fc.integer({ min: 0, max: 50 }), { nil: undefined });
const chordSpecArb: fc.Arbitrary<ChordSpec> = fc.record({
  degree: fc.integer({ min: 0, max: 6 }),
  inversion: fc.integer({ min: 0, max: 2 }),
  octave: fc.integer({ min: 0, max: 1 }),
});

describe('Property 8: Bassline follows chord roots, or root and fifth without chords', () => {
  it('Property 8: with a random diatonic chords track (1 to 32 bars, all keys and scales), every bar starts with the chord root and uses only its root and fifth', () => {
    fc.assert(
      fc.property(
        fc.array(chordSpecArb, { minLength: 1, maxLength: 32 }),
        seedArb,
        variantArb,
        (progression, seed, variant) => {
          const bars = progression.length;
          for (const key of KEYS) {
            for (const scale of SCALES) {
              const chords = progression.flatMap((spec, bar) => voiceChord(key, scale, spec, bar));
              const bass = generateBassline({ key, scale, bars, seed, variant, chords });
              const harmonyOf = (bar: number): Harmony =>
                triadHarmony(key, scale, (progression[bar] as ChordSpec).degree);
              const problems = violations(bass, key, scale, bars, harmonyOf, true);
              if (problems.length > 0) fail(key, scale, problems);
            }
          }
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it('Property 8: without chords (no track or an empty one, 1 to 32 bars, all keys and scales), only the key root and fifth are used', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 32 }),
        seedArb,
        variantArb,
        fc.constantFrom<readonly NoteDraft[] | undefined>(undefined, []),
        (bars, seed, variant, chords) => {
          for (const key of KEYS) {
            for (const scale of SCALES) {
              const bass = generateBassline({ key, scale, bars, seed, variant, chords });
              const keyHarmony: Harmony = { root: key, fifth: mod12(key + 7) };
              const problems = violations(bass, key, scale, bars, () => keyHarmony, false);
              if (problems.length > 0) fail(key, scale, problems);
            }
          }
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});
