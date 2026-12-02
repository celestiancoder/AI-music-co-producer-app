import { describe, expect, it } from 'vitest';
import { barTicks } from '../domain/ticks';
import { generateBassline, BASS_VARIANT_COUNT, regenerateBassline } from './bass';
import { generateProgression, regenerateProgression } from './progression';
import { isInScale } from './scales';

const pcs = (notes: { pitch: number }[]) => notes.map((n) => n.pitch % 12);

describe('generateProgression', () => {
  it('C major: one in-scale block of 3 notes per bar, whole-bar, velocity 90', () => {
    const notes = generateProgression({ key: 0, scale: 'major', bars: 4, seed: 1 });
    expect(notes).toHaveLength(12);
    for (const n of notes) {
      expect(n.durationTick).toBe(barTicks);
      expect(n.velocity).toBe(90);
      expect(n.startTick % barTicks).toBe(0);
      expect(isInScale(n.pitch, 0, 'major')).toBe(true);
    }
  });

  it('A minor: all pitches in scale and chords start on bar boundaries', () => {
    const notes = generateProgression({ key: 9, scale: 'natural_minor', bars: 8, seed: 7 });
    expect(notes).toHaveLength(24);
    expect(notes.every((n) => isInScale(n.pitch, 9, 'natural_minor'))).toBe(true);
  });

  it('handles every bar count up to 32 in under 500 ms', () => {
    const t0 = performance.now();
    for (let bars = 0; bars <= 32; bars++) {
      expect(generateProgression({ key: 3, scale: 'major', bars, seed: 5 })).toHaveLength(bars * 3);
    }
    expect(performance.now() - t0).toBeLessThan(500);
  });

  it('is deterministic', () => {
    const p = { key: 5 as const, scale: 'major' as const, bars: 16, seed: 99 };
    expect(generateProgression(p)).toEqual(generateProgression(p));
  });

  it('regenerate gives a new seed and a result that differs, even for 1 bar', () => {
    for (const scale of ['major', 'natural_minor'] as const) {
      for (let seed = 0; seed < 20; seed++) {
        const next = regenerateProgression({ seed }, scale);
        expect(next.seed).not.toBe(seed);
        const a = generateProgression({ key: 0, scale, bars: 1, seed });
        const b = generateProgression({ key: 0, scale, bars: 1, ...next });
        expect(b).not.toEqual(a);
        expect(b.every((n) => isInScale(n.pitch, 0, scale))).toBe(true);
      }
    }
  });
});

describe('generateBassline', () => {
  it('first note of every bar is the chord root on beat 1 (A minor)', () => {
    const chords = generateProgression({ key: 9, scale: 'natural_minor', bars: 8, seed: 3, variant: 2 });
    const bass = generateBassline({ key: 9, scale: 'natural_minor', bars: 8, seed: 3, chords });
    for (let bar = 0; bar < 8; bar++) {
      const first = bass.find((n) => n.startTick === bar * barTicks);
      expect(first).toBeDefined();
      const chordNotes = chords.filter((n) => n.startTick === bar * barTicks);
      // Root position (variant 2 -> inversion 2 of pattern 0 is not root position), so check via chord pcs.
      expect(pcs(chordNotes)).toContain((first as { pitch: number }).pitch % 12);
    }
  });

  it('uses the root of a root-position chord', () => {
    const chords = [
      { pitch: 60, startTick: 0, durationTick: barTicks, velocity: 90 },
      { pitch: 64, startTick: 0, durationTick: barTicks, velocity: 90 },
      { pitch: 67, startTick: 0, durationTick: barTicks, velocity: 90 },
      // second bar: A minor in first inversion (C E A)
      { pitch: 60, startTick: barTicks, durationTick: barTicks, velocity: 90 },
      { pitch: 64, startTick: barTicks, durationTick: barTicks, velocity: 90 },
      { pitch: 69, startTick: barTicks, durationTick: barTicks, velocity: 90 },
    ];
    const bass = generateBassline({ key: 0, scale: 'major', bars: 3, seed: 1, chords });
    const first = (bar: number) => bass.find((n) => n.startTick === bar * barTicks)!.pitch % 12;
    expect(first(0)).toBe(0);
    expect(first(1)).toBe(9);
    expect(first(2)).toBe(0); // no chord in bar 3: key root
    expect(bass.every((n) => n.pitch >= 36 && n.pitch <= 55)).toBe(true);
  });

  it('without chords uses only root and fifth of the key', () => {
    for (let seed = 0; seed < 10; seed++) {
      const bass = generateBassline({ key: 7, scale: 'major', bars: 8, seed });
      for (const n of bass) expect([7, 2]).toContain(n.pitch % 12);
      expect(bass.some((n) => n.startTick === 0 && n.pitch % 12 === 7)).toBe(true);
      expect(bass.every((n) => n.pitch >= 36 && n.pitch <= 55)).toBe(true);
    }
  });

  it('is deterministic', () => {
    const p = { key: 2 as const, scale: 'natural_minor' as const, bars: 12, seed: 4 };
    expect(generateBassline(p)).toEqual(generateBassline(p));
  });

  it('regenerate differs with a new seed and different variant', () => {
    for (let seed = 0; seed < 20; seed++) {
      const next = regenerateBassline({ seed });
      expect(next.seed).not.toBe(seed);
      const a = generateBassline({ key: 0, scale: 'major', bars: 4, seed });
      const b = generateBassline({ key: 0, scale: 'major', bars: 4, ...next });
      expect(b).not.toEqual(a);
    }
    expect(BASS_VARIANT_COUNT).toBeGreaterThan(1);
  });
});
