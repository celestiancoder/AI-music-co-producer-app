import { describe, it } from 'vitest';
import fc from 'fast-check';
import type { PitchClass, ScaleId } from '../domain/types';
import { barTicks } from '../domain/ticks';
import { diatonicTriads } from './chords';
import { generateProgression } from './progression';
import { isInScale } from './scales';

const arbParams = fc.record({
  key: fc.integer({ min: 0, max: 11 }).map((k) => k as PitchClass),
  scale: fc.constantFrom<ScaleId>('major', 'natural_minor'),
  bars: fc.integer({ min: 0, max: 32 }),
  seed: fc.integer({ min: 0, max: 0xffffffff }),
  variant: fc.option(fc.integer({ min: 0, max: 50 }), { nil: undefined }),
});

const sortedKey = (pcs: number[]): string => [...new Set(pcs)].sort((a, b) => a - b).join(',');

describe('Property 7: Generated chords are diatonic, in scale and cover the loop', () => {
  it('Property 7: pitches are in scale, one diatonic triad per bar, no gaps, fields in range', () => {
    fc.assert(
      fc.property(arbParams, (p) => {
        const notes = generateProgression(p);
        const triadKeys = new Set(diatonicTriads(p.key, p.scale).map((t) => sortedKey(t.tones)));

        for (const n of notes) {
          if (!isInScale(n.pitch, p.key, p.scale)) return false;
          if (!Number.isInteger(n.pitch) || n.pitch < 0 || n.pitch > 127) return false;
          if (!Number.isInteger(n.startTick) || n.startTick < 0) return false;
          if (!Number.isInteger(n.durationTick) || n.durationTick < 1) return false;
          if (!Number.isInteger(n.velocity) || n.velocity < 1 || n.velocity > 127) return false;
          if (n.startTick + n.durationTick > p.bars * barTicks) return false;
        }

        for (let bar = 0; bar < p.bars; bar++) {
          const group = notes.filter((n) => n.startTick === bar * barTicks);
          if (group.length === 0) return false;
          if (!group.every((n) => n.durationTick === barTicks)) return false;
          if (!triadKeys.has(sortedKey(group.map((n) => n.pitch % 12)))) return false;
        }
        // Every note belongs to exactly one bar group, so no stray notes.
        const covered = notes.filter((n) => n.startTick % barTicks === 0 && n.startTick < p.bars * barTicks);
        return covered.length === notes.length;
      }),
      { numRuns: 300 },
    );
  });

  it('Property 7: all 12 keys and both scales are covered for every bar count', () => {
    for (let key = 0; key < 12; key++) {
      for (const scale of ['major', 'natural_minor'] as const) {
        for (const bars of [0, 1, 4, 32]) {
          const notes = generateProgression({ key: key as PitchClass, scale, bars, seed: key + bars });
          const starts = new Set(notes.map((n) => n.startTick));
          if (starts.size !== bars) throw new Error(`key ${key} ${scale} bars ${bars}: ${starts.size} chords`);
          if (!notes.every((n) => isInScale(n.pitch, key as PitchClass, scale))) {
            throw new Error(`key ${key} ${scale}: pitch out of scale`);
          }
        }
      }
    }
  });

  it('Property 7: 32 bars generate within 500 ms', () => {
    fc.assert(
      fc.property(arbParams, (p) => {
        const t0 = performance.now();
        generateProgression({ ...p, bars: 32 });
        return performance.now() - t0 < 500;
      }),
      { numRuns: 100 },
    );
  });
});
