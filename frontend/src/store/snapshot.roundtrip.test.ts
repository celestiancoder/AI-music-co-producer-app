// Property 11: Snapshot serialization round trip. Validates: Requirements 7.9.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { validateSnapshot } from '../domain/snapshotSchema';
import type {
  Note,
  PitchClass,
  ProjectDocument,
  Track,
  TrackType,
} from '../domain/types';
import { buildCompositionSnapshot, buildValidatedSnapshot } from './snapshot';

const TICKS_PER_BAR = 480 * 4;
const TYPES: TrackType[] = ['drums', 'bass', 'chords', 'melody', 'lead'];

// The marker makes accidental matches with snapshot keys or values (e.g. "kick", "0") impossible.
const nameArb = fc
  .string({ maxLength: 40 })
  .map((s) => `\u2603NM${s}`.slice(0, 50));

const noteArb = (bars: number): fc.Arbitrary<Omit<Note, 'id'>> =>
  fc.record({
    pitch: fc.integer({ min: 0, max: 127 }),
    // up to one bar past the loop end, so some notes sit outside the loop
    startTick: fc.integer({ min: 0, max: (bars + 1) * TICKS_PER_BAR }),
    durationTick: fc.integer({ min: 1, max: 2 * TICKS_PER_BAR }),
    velocity: fc.integer({ min: 1, max: 127 }),
  });

const laneArb = fc.array(fc.boolean(), { minLength: 16, maxLength: 16 });
const drumPatternArb = fc
  .record({ kick: laneArb, snare: laneArb, closed_hat: laneArb, open_hat: laneArb })
  .map((steps) => ({ stepCount: 16 as const, steps }));

const documentArb: fc.Arbitrary<ProjectDocument> = fc
  .record({
    bpm: fc.integer({ min: 40, max: 240 }),
    key: fc.integer({ min: 0, max: 11 }),
    scale: fc.constantFrom('major' as const, 'natural_minor' as const),
    bars: fc.integer({ min: 1, max: 8 }),
    loopEnabled: fc.boolean(),
  })
  .chain((s) =>
    fc
      .array(
        fc.record({
          type: fc.constantFrom(...TYPES),
          name: nameArb,
          notes: fc.array(noteArb(s.bars), { maxLength: 20 }),
          pattern: drumPatternArb,
          volume: fc.double({ min: 0, max: 1, noNaN: true }),
          mute: fc.boolean(),
          solo: fc.boolean(),
        }),
        { minLength: 1, maxLength: 16 },
      )
      .chain((specs) =>
        nameArb.map((projectName) => {
          const tracks: Track[] = specs.map((t, i) => {
            const isDrums = t.type === 'drums';
            const track: Track = {
              id: `track-${i}`,
              name: t.name,
              type: t.type,
              voicePreset: 'default',
              mixer: { volume: t.volume, mute: t.mute, solo: t.solo },
              notes: isDrums ? [] : t.notes.map((n, j) => ({ ...n, id: `n-${i}-${j}` })),
            };
            if (isDrums) track.drumPattern = t.pattern;
            return track;
          });
          // The project name is not part of ProjectDocument; it lives on StoredProject.
          // It is generated here so the "no names in snapshot" check covers it too.
          const doc = {
            schemaVersion: 1,
            settings: {
              bpm: s.bpm,
              key: s.key as PitchClass,
              scale: s.scale,
              loop: { bars: s.bars, enabled: s.loopEnabled },
            },
            tracks,
          } satisfies ProjectDocument;
          return Object.assign(doc, { __projectName: projectName }) as ProjectDocument;
        }),
      ),
  );

const projectNameOf = (doc: ProjectDocument): string =>
  (doc as unknown as { __projectName: string }).__projectName;

describe('Property 11: Snapshot serialization round trip (Req 7.9)', () => {
  it('Property 11: JSON round trip preserves the snapshot and it stays valid', () => {
    fc.assert(
      fc.property(documentArb, (doc) => {
        const snapshot = buildCompositionSnapshot(doc);
        const json = JSON.stringify(snapshot);
        const parsed = JSON.parse(json);

        expect(parsed).toEqual(snapshot);
        expect(validateSnapshot(snapshot)).toBeNull();
        expect(validateSnapshot(parsed)).toBeNull();
        expect(JSON.stringify(parsed)).toBe(json);
        expect(buildValidatedSnapshot(doc).ok).toBe(true);
      }),
      { numRuns: 200 },
    );
  });

  it('Property 11: snapshot holds only JSON-safe values (no undefined, NaN, Infinity)', () => {
    const check = (v: unknown): boolean => {
      if (v === null || typeof v === 'string' || typeof v === 'boolean') return true;
      if (typeof v === 'number') return Number.isFinite(v);
      if (Array.isArray(v)) return v.every(check);
      if (typeof v === 'object') return Object.values(v as object).every(check);
      return false; // undefined, function, symbol, bigint
    };
    fc.assert(
      fc.property(documentArb, (doc) => {
        expect(check(buildCompositionSnapshot(doc))).toBe(true);
      }),
      { numRuns: 100 },
    );
  });

  it('Property 11: no track name or project name appears in the serialized snapshot', () => {
    fc.assert(
      fc.property(documentArb, (doc) => {
        const json = JSON.stringify(buildCompositionSnapshot(doc));
        for (const t of doc.tracks) {
          expect(json.includes(t.name)).toBe(false);
          expect(json.includes(JSON.stringify(t.name).slice(1, -1))).toBe(false);
        }
        expect(json.includes(projectNameOf(doc))).toBe(false);
      }),
      { numRuns: 100 },
    );
  });
});
