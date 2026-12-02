import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { PPQ, secondsToTicks, ticksToSeconds } from './ticks';

const bpmArb = fc.integer({ min: 40, max: 240 });
const tickArb = fc.integer({ min: 0, max: 1_000_000 });

describe('ticks', () => {
  it('Property 3: ticks -> seconds -> ticks returns the original tick for any bpm 40..240', () => {
    // **Validates: Requirements 14.3, 14.13**
    fc.assert(
      fc.property(tickArb, bpmArb, (ticks, bpm) => {
        const back = secondsToTicks(ticksToSeconds(ticks, bpm), bpm);
        expect(Math.abs(back - ticks)).toBeLessThanOrEqual(1);
        expect(back).toBe(ticks);
      }),
      { numRuns: 200 },
    );
  });

  it('Property 3: tick values do not depend on bpm, only seconds scale', () => {
    // **Validates: Requirements 14.3, 14.13**
    fc.assert(
      fc.property(fc.array(tickArb, { minLength: 1, maxLength: 20 }), bpmArb, bpmArb, (notes, a, b) => {
        const atA = notes.map((t) => ticksToSeconds(t, a));
        const atB = notes.map((t) => ticksToSeconds(t, b));
        // Stored ticks survive a conversion at either tempo unchanged.
        expect(atA.map((s) => secondsToTicks(s, a))).toEqual(notes);
        expect(atB.map((s) => secondsToTicks(s, b))).toEqual(notes);
        // Seconds scale inversely with bpm: seconds * bpm is constant.
        atA.forEach((secondsA, i) => {
          const secondsB = atB[i] as number; // same length as atA by construction
          expect(secondsA * a).toBeCloseTo(secondsB * b, 6);
        });
      }),
      { numRuns: 200 },
    );
  });

  it('one quarter note at 120 bpm is 0.5 seconds', () => {
    expect(ticksToSeconds(PPQ, 120)).toBeCloseTo(0.5, 10);
    expect(secondsToTicks(0.5, 120)).toBe(PPQ);
  });
});
