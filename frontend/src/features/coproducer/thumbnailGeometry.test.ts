import { describe, expect, it } from 'vitest';
import type { CandidatePattern, DrumLane, NoteDraft } from '../../domain/types';
import { LAYER_COLOURS, describePattern, thumbnailGeometry } from './thumbnailGeometry';

const size = { width: 240, height: 64 };
const note = (pitch: number, startTick: number, durationTick = 120): NoteDraft => ({
  pitch,
  startTick,
  durationTick,
  velocity: 90,
});
const notes = (list: NoteDraft[]): CandidatePattern => ({ kind: 'notes', notes: list });
const drums = (steps: Partial<Record<DrumLane, number[]>>, stepCount: 16 | 32 = 16): CandidatePattern => ({
  kind: 'drums',
  stepCount,
  steps: { kick: [], snare: [], closed_hat: [], open_hat: [], ...steps },
});

function expectInside(g: ReturnType<typeof thumbnailGeometry>) {
  for (const m of g.marks) {
    expect(m.w).toBeGreaterThan(0);
    expect(m.h).toBeGreaterThan(0);
    expect(m.x).toBeGreaterThanOrEqual(0);
    expect(m.y).toBeGreaterThanOrEqual(0);
    expect(m.x + m.w).toBeLessThanOrEqual(g.width + 1e-9);
    expect(m.y + m.h).toBeLessThanOrEqual(g.height + 1e-9);
  }
}

describe('thumbnailGeometry notes', () => {
  it('draws a single note as one visible mark', () => {
    const g = thumbnailGeometry(notes([note(40, 0, 480)]), 4, size);
    expect(g.marks).toHaveLength(1);
    expect(g.marks[0]!.w).toBeCloseTo((480 / 7680) * 240);
    expectInside(g);
  });

  it('keeps one mark per note for stacked chord notes, higher pitch higher on screen', () => {
    const g = thumbnailGeometry(notes([note(60, 0, 480), note(64, 0, 480), note(67, 0, 480)]), 4, size);
    expect(g.marks).toHaveLength(3);
    expect(g.marks[2]!.y).toBeLessThan(g.marks[1]!.y);
    expect(g.marks[1]!.y).toBeLessThan(g.marks[0]!.y);
    expectInside(g);
  });

  it('fits a very wide pitch range inside the bounds', () => {
    const g = thumbnailGeometry(notes([note(0, 0), note(127, 120), note(64, 240)]), 4, size);
    expect(g.marks).toHaveLength(3);
    expectInside(g);
  });

  it('maps time across the full width and adds bar lines in the background', () => {
    const g = thumbnailGeometry(notes([note(50, 3840)]), 4, size);
    expect(g.marks[0]!.x).toBeCloseTo(120);
    expect(g.background).toHaveLength(3);
  });

  it('clips notes past the loop end but keeps one mark each', () => {
    const g = thumbnailGeometry(notes([note(50, 7000, 5000), note(52, 9000, 120)]), 4, size);
    expect(g.marks).toHaveLength(2);
    expectInside(g);
  });

  it('returns no marks for an empty pattern', () => {
    expect(thumbnailGeometry(notes([]), 4, size).marks).toHaveLength(0);
  });
});

describe('thumbnailGeometry drums', () => {
  it('has all cells in the background when no step is active', () => {
    const g = thumbnailGeometry(drums({}), 4, size);
    expect(g.marks).toHaveLength(0);
    expect(g.background).toHaveLength(16 * 4);
  });

  it('gives one mark per distinct active step and skips out-of-range or repeated steps', () => {
    const g = thumbnailGeometry(drums({ kick: [0, 4, 4, 8, 99], snare: [4] }), 4, size);
    expect(g.marks).toHaveLength(4);
    expect(g.background).toHaveLength(64 - 4);
    expectInside(g);
  });

  it('handles a full 32 step grid', () => {
    const all = Array.from({ length: 32 }, (_, i) => i);
    const g = thumbnailGeometry(drums({ kick: all, snare: all, closed_hat: all, open_hat: all }, 32), 2, size);
    expect(g.marks).toHaveLength(128);
    expect(g.background).toHaveLength(0);
    expectInside(g);
  });

  it('places the kick on the bottom row and open hat on the top row', () => {
    const g = thumbnailGeometry(drums({ kick: [0], open_hat: [0] }), 1, size);
    const [top, bottom] = [...g.marks].sort((a, b) => a.y - b.y);
    expect(top!.y).toBeLessThan(size.height / 4);
    expect(bottom!.y).toBeGreaterThan((size.height * 3) / 4 - 1);
  });
});

describe('describePattern', () => {
  it('describes notes with plural and singular counts', () => {
    const eight = notes(Array.from({ length: 8 }, (_, i) => note(40, i * 120)));
    expect(describePattern('bass', eight, 4)).toBe('Bass pattern, 8 notes across 4 bars');
    expect(describePattern('melody', notes([note(72, 0)]), 1)).toBe('Melody pattern, 1 note across 1 bar');
  });

  it('describes drums by distinct active steps', () => {
    const p = drums({ kick: [0, 4, 8, 12], snare: [4, 12], closed_hat: [2, 2] });
    expect(describePattern('drums', p, 4)).toBe('Drums pattern, 7 active steps across 4 bars');
    expect(describePattern('drums', drums({ kick: [0] }), 1)).toBe('Drums pattern, 1 active step across 1 bar');
  });

  it('contains no MIDI numbers or tick values beyond the counts', () => {
    const text = describePattern('chords', notes([note(60, 1920, 480)]), 2);
    expect(text).toBe('Chords pattern, 1 note across 2 bars');
    expect(text).not.toMatch(/60|1920|480/);
  });
});

describe('LAYER_COLOURS', () => {
  it('has a distinct colour per layer', () => {
    expect(new Set(Object.values(LAYER_COLOURS)).size).toBe(4);
  });
});
