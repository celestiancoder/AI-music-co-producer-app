// Property 32: Thumbnail mark count equals pattern size.
// **Validates: Requirements 8.17, 8.18, 8.20**
import { describe, it } from 'vitest';
import fc from 'fast-check';
import type { CandidatePattern, NoteDraft } from '../../domain/types';
import { barTicks } from '../../domain/ticks';
import { thumbnailGeometry, type ThumbnailGeometry } from './thumbnailGeometry';

const EPS = 1e-9;

const sizeArb = fc.record({
  width: fc.integer({ min: 16, max: 800 }),
  height: fc.integer({ min: 8, max: 300 }),
});

function notesArb(loopBars: number) {
  const noteArb: fc.Arbitrary<NoteDraft> = fc.record({
    pitch: fc.integer({ min: 0, max: 127 }),
    startTick: fc.integer({ min: 0, max: loopBars * barTicks + 2 * barTicks }),
    durationTick: fc.integer({ min: 1, max: 4 * barTicks }),
    velocity: fc.integer({ min: 1, max: 127 }),
  });
  return fc.array(noteArb, { minLength: 0, maxLength: 64 });
}

const stepsArb = fc.array(fc.integer({ min: -5, max: 40 }), { maxLength: 60 });

function expectInside(g: ThumbnailGeometry): void {
  for (const m of g.marks) {
    if (!(m.w > 0 && m.h > 0)) throw new Error(`non-positive mark ${JSON.stringify(m)}`);
    if (m.x < -EPS || m.y < -EPS || m.x + m.w > g.width + EPS || m.y + m.h > g.height + EPS) {
      throw new Error(`mark outside ${g.width}x${g.height}: ${JSON.stringify(m)}`);
    }
  }
}

describe('Property 32: thumbnail mark count equals pattern size', () => {
  it('Property 32: notes pattern yields exactly one in-bounds mark per note', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 8 }).chain((bars) => fc.tuple(fc.constant(bars), notesArb(bars))),
        sizeArb,
        ([loopBars, notes], size) => {
          const pattern: CandidatePattern = { kind: 'notes', notes };
          const g = thumbnailGeometry(pattern, loopBars, size);
          if (g.marks.length !== notes.length) return false;
          expectInside(g);
          return true;
        },
      ),
      { numRuns: 200 },
    );
  });

  it('Property 32: drum pattern yields one in-bounds mark per distinct in-range active step', () => {
    fc.assert(
      fc.property(
        fc.constantFrom<16 | 32>(16, 32),
        stepsArb,
        stepsArb,
        stepsArb,
        stepsArb,
        sizeArb,
        (stepCount, kick, snare, closed_hat, open_hat, size) => {
          const steps = { kick, snare, closed_hat, open_hat };
          let expected = 0;
          for (const list of Object.values(steps)) {
            expected += new Set(list.filter((i) => i >= 0 && i < stepCount)).size;
          }
          const g = thumbnailGeometry({ kind: 'drums', stepCount, steps }, 1, size);
          if (g.marks.length !== expected) return false;
          if (g.marks.length + g.background.length !== stepCount * 4) return false;
          expectInside(g);
          return true;
        },
      ),
      { numRuns: 200 },
    );
  });
});
