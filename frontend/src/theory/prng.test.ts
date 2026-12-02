import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createRng } from './prng';

// Known outputs, printed once. The Python port (task 23.1) must reproduce them.
const KNOWN: Record<number, number[]> = {
  1: [0.6270739405881613, 0.002735721180215478, 0.5274470399599522, 0.9810509674716741, 0.9683778982143849],
  42: [0.6011037519201636, 0.44829055899754167, 0.8524657934904099, 0.6697340414393693, 0.17481389874592423],
  12345: [0.9797282677609473, 0.3067522644996643, 0.484205421525985, 0.817934412509203, 0.5094283693470061],
};

describe('createRng', () => {
  it.each(Object.keys(KNOWN).map(Number))('seed %i gives the known first 5 outputs', (seed) => {
    const rng = createRng(seed);
    expect([0, 1, 2, 3, 4].map(() => rng.next())).toEqual(KNOWN[seed]);
  });

  it('nextInt and pick stay in range and reject bad input', () => {
    const rng = createRng(7);
    for (let i = 0; i < 200; i++) {
      const n = rng.nextInt(5);
      expect(n).toBeGreaterThanOrEqual(0);
      expect(n).toBeLessThan(5);
    }
    expect(['a', 'b', 'c']).toContain(rng.pick(['a', 'b', 'c']));
    expect(() => rng.nextInt(0)).toThrow(RangeError);
    expect(() => rng.pick([])).toThrow(RangeError);
  });

  // Correctness Property: determinism (same seed, same sequence).
  it('Property: the same seed always gives the same sequence, in [0, 1)', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 0xffffffff }), (seed) => {
        const a = createRng(seed);
        const b = createRng(seed);
        for (let i = 0; i < 20; i++) {
          const x = a.next();
          expect(x).toBe(b.next());
          expect(x).toBeGreaterThanOrEqual(0);
          expect(x).toBeLessThan(1);
        }
      }),
      { numRuns: 100 },
    );
  });
});
