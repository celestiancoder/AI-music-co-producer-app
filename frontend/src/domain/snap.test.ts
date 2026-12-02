import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { clamp, gridTicks, moveNote, resizeNote, snapDown, snapNearest } from './snap';
import type { GridDivision } from './types';

const RUNS = { numRuns: 200 };
const division = fc.constantFrom<GridDivision>('1/4', '1/8', '1/16');
const grid = division.map(gridTicks);
// Pointer positions: whole ticks or fractions of a tick (sixteenths), avoiding denormal doubles.
const pointer = fc.integer({ min: -1_600_000, max: 1_600_000 }).map((n) => n / 16);
const tick = fc.integer({ min: -100_000, max: 100_000 });
const isMultiple = (v: number, g: number): boolean => v % g === 0;

describe('Property 4: snapping and clamping stay on the grid and inside bounds', () => {
  it('Property 4: gridTicks gives 480/240/120', () => {
    expect(gridTicks('1/4')).toBe(480);
    expect(gridTicks('1/8')).toBe(240);
    expect(gridTicks('1/16')).toBe(120);
  });

  it('Property 4: snapDown is a grid multiple at or before the input, within one division', () => {
    fc.assert(
      fc.property(pointer, grid, (t, g) => {
        const s = snapDown(t, g);
        expect(isMultiple(s, g)).toBe(true);
        expect(s).toBeLessThanOrEqual(t);
        expect(t - s).toBeLessThan(g);
      }),
      RUNS,
    );
  });

  it('Property 4: snapNearest is a grid multiple within half a division', () => {
    fc.assert(
      fc.property(pointer, grid, (t, g) => {
        const s = snapNearest(t, g);
        expect(isMultiple(s, g)).toBe(true);
        expect(Math.abs(s - t)).toBeLessThanOrEqual(g / 2);
      }),
      RUNS,
    );
  });

  it('Property 4: clamp stays within bounds and is identity inside them', () => {
    fc.assert(
      fc.property(tick, tick, tick, (v, a, b) => {
        const lo = Math.min(a, b);
        const hi = Math.max(a, b);
        const c = clamp(v, lo, hi);
        expect(c).toBeGreaterThanOrEqual(lo);
        expect(c).toBeLessThanOrEqual(hi);
        if (v >= lo && v <= hi) expect(c).toBe(v);
      }),
      RUNS,
    );
  });

  it('Property 4: moveNote gives startTick >= 0 on the grid and pitch in 0..127', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 100_000 }),
        fc.integer({ min: 0, max: 127 }),
        tick,
        fc.integer({ min: -300, max: 300 }),
        grid,
        (startTick, pitch, dx, dRows, g) => {
          const r = moveNote({ startTick, pitch }, dx, dRows, g);
          expect(r.startTick).toBeGreaterThanOrEqual(0);
          expect(isMultiple(r.startTick, g)).toBe(true);
          expect(Number.isInteger(r.pitch)).toBe(true);
          expect(r.pitch).toBeGreaterThanOrEqual(0);
          expect(r.pitch).toBeLessThanOrEqual(127);
        },
      ),
      RUNS,
    );
  });

  it('Property 4: moveNote moves pitch down for positive dRows when in range', () => {
    expect(moveNote({ startTick: 0, pitch: 60 }, 0, 2, 120).pitch).toBe(58);
    expect(moveNote({ startTick: 0, pitch: 1 }, 0, 5, 120).pitch).toBe(0);
    expect(moveNote({ startTick: 0, pitch: 126 }, 0, -5, 120).pitch).toBe(127);
  });

  it('Property 4: resizeNote gives a whole multiple of the grid, at least one division', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 100_000 }),
        tick,
        grid,
        (durationTick, dx, g) => {
          const { durationTick: d } = resizeNote({ durationTick }, dx, g);
          expect(isMultiple(d, g)).toBe(true);
          expect(d).toBeGreaterThanOrEqual(g);
        },
      ),
      RUNS,
    );
  });
});

