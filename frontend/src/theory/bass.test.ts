import { describe, expect, it } from 'vitest';
import { barTicks } from '../domain/ticks';
import type { NoteDraft } from '../domain/types';
import { generateBassline } from './bass';
import { isInScale } from './scales';

describe('generateBassline over a diminished chord', () => {
  // Property 8 example: D-F-Ab (D diminished) in C natural minor.
  it('plays the fifth 6 semitones above the root (Ab), which stays in key', () => {
    const chords: NoteDraft[] = [62, 65, 68].map((pitch) => ({
      pitch,
      startTick: 0,
      durationTick: barTicks,
      velocity: 90,
    }));
    const bass = generateBassline({ key: 0, scale: 'natural_minor', bars: 1, seed: 0, variant: 10, chords });
    const root = 36 + 2; // D
    const pitches = new Set(bass.map((n) => n.pitch));
    expect(pitches).toEqual(new Set([root, root + 6]));
    for (const n of bass) expect(isInScale(n.pitch, 0, 'natural_minor')).toBe(true);
  });
});
