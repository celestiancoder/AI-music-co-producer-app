// Example companions to Property 9: Generators are deterministic and regenerate changes the result.
// Requirements 6.1, 6.8, 6.9, 18.1, 18.13.
import { describe, expect, it } from 'vitest';
import { barTicks } from '../domain/ticks';
import type { PitchClass, ScaleId } from '../domain/types';
import { generateBassline, regenerateBassline } from './bass';
import { generateProgression, regenerateProgression } from './progression';
import { isInScale } from './scales';

interface SeedState {
  seed: number;
  variant?: number;
}

const firstPitchClassPerBar = (notes: { pitch: number; startTick: number }[], bars: number): number[] =>
  Array.from({ length: bars }, (_, bar) => {
    const first = notes.find((n) => n.startTick === bar * barTicks);
    return first === undefined ? -1 : first.pitch % 12;
  });

describe('Property 9 examples: two consecutive runs give identical output', () => {
  it('chords, then a bassline from those chords, are identical on a second run (E minor, 8 bars, seed 42)', () => {
    const run = () => {
      const chords = generateProgression({ key: 4, scale: 'natural_minor', bars: 8, seed: 42 });
      const bass = generateBassline({ key: 4, scale: 'natural_minor', bars: 8, seed: 42, chords });
      return { chords, bass };
    };
    const first = run();
    const second = run();
    expect(second).toEqual(first);
    expect(first.chords).toHaveLength(24);
    expect(first.bass.length).toBeGreaterThanOrEqual(8);
  });

  it('has no side effects: the chords input is not changed and editing a result does not leak into the next run', () => {
    const params = { key: 2 as PitchClass, scale: 'major' as ScaleId, bars: 4, seed: 7 };
    const chords = generateProgression(params);
    // Notes are flat objects, so copying each note is a full copy.
    const chordsBefore = chords.map((n) => ({ ...n }));
    const bass = generateBassline({ ...params, chords });
    expect(chords).toEqual(chordsBefore);

    const bassBefore = bass.map((n) => ({ ...n }));
    (bass[0] as { pitch: number }).pitch = 0;
    chords.length = 0;
    expect(generateProgression(params)).toEqual(chordsBefore);
    expect(generateBassline({ ...params, chords: chordsBefore })).toEqual(bassBefore);
  });
});

describe('Property 9 examples: pressing regenerate gives a new result each time', () => {
  it.each(['major', 'natural_minor'] as const)(
    'chords in C %s: three presses in a row each change the result and stay in scale',
    (scale) => {
      const base = { key: 0 as PitchClass, scale, bars: 4 };
      let state: SeedState = { seed: 42 };
      let prev = generateProgression({ ...base, ...state });
      for (let press = 1; press <= 3; press++) {
        const next = regenerateProgression(state, scale);
        expect(next.seed, `press ${press}`).not.toBe(state.seed);
        const out = generateProgression({ ...base, ...next });
        expect(out, `press ${press}`).not.toEqual(prev);
        expect(out.every((n) => isInScale(n.pitch, 0, scale)), `press ${press}`).toBe(true);
        // The same press from the same state is repeatable.
        expect(generateProgression({ ...base, ...regenerateProgression(state, scale) })).toEqual(out);
        prev = out;
        state = next;
      }
    },
  );

  it('bass over I–V–vi–IV in D major: three presses each change the result and keep the chord roots on beat 1', () => {
    const base = { key: 2 as PitchClass, scale: 'major' as ScaleId, bars: 4 };
    const chords = generateProgression({ ...base, seed: 1, variant: 0 }); // D A Bm G
    const roots = [2, 9, 11, 7];
    let state: SeedState = { seed: 42 };
    let prev = generateBassline({ ...base, ...state, chords });
    expect(firstPitchClassPerBar(prev, 4)).toEqual(roots);
    for (let press = 1; press <= 3; press++) {
      const next = regenerateBassline(state);
      expect(next.seed, `press ${press}`).not.toBe(state.seed);
      const out = generateBassline({ ...base, ...next, chords });
      expect(out, `press ${press}`).not.toEqual(prev);
      expect(firstPitchClassPerBar(out, 4), `press ${press}`).toEqual(roots);
      expect(generateBassline({ ...base, ...regenerateBassline(state), chords })).toEqual(out);
      prev = out;
      state = next;
    }
  });
});
