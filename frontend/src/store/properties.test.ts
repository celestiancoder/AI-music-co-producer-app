// Property tests for Properties 1, 2 and 5 of the design's Correctness Properties.
import fc from 'fast-check';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  validateBpm,
  validateDocument,
  validateProjectName,
  validateRefinementText,
  validateTrackName,
  validateVelocity,
} from '../domain/validation';
import type { ProjectDocument } from '../domain/types';
import { addNote, moveNotes, newProject, resizeNote, setMute, setSolo, setVelocity, setVolume } from './actions';
import { createTrack, getState } from './projectStore';
import { selectAudibleTrackIds } from './selectors';

const RUNS = { numRuns: 200 };

// ---- Property 1 ----

/** Numbers and non-numbers, weighted toward the range edges. */
const anyValue = (min: number, max: number) =>
  fc.oneof(
    fc.integer({ min: min - 5, max: max + 5 }),
    fc.integer({ min: -1000, max: 1000 }),
    fc.double({ noNaN: false }),
    fc.double({ min: min - 1, max: max + 1 }),
    fc.constantFrom(NaN, Infinity, -Infinity, min, max, min - 1, max + 1),
    fc.string(),
    fc.constantFrom(null, undefined, true, {}, []),
  );

const numberRule = (min: number, max: number) => (v: unknown) =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

const textRule = (min: number, max: number) => (v: unknown) =>
  typeof v === 'string' && v.length >= min && v.length <= max;

describe('Property 1: Input validation accepts exactly the valid range', () => {
  const numeric: [string, (v: unknown) => unknown, number, number][] = [
    ['validateBpm', validateBpm, 40, 240],
    ['validateVelocity', validateVelocity, 1, 127],
  ];
  for (const [name, fn, min, max] of numeric) {
    it(`Property 1: ${name} accepts iff integer in ${min}..${max}`, () => {
      fc.assert(
        fc.property(anyValue(min, max), (v) => {
          expect(fn(v) === null).toBe(numberRule(min, max)(v));
        }),
        RUNS,
      );
    });
  }

  const texts: [string, (v: unknown) => unknown, number, number][] = [
    ['validateProjectName', validateProjectName, 1, 100],
    ['validateTrackName', validateTrackName, 1, 50],
    ['validateRefinementText', validateRefinementText, 1, 200],
  ];
  for (const [name, fn, min, max] of texts) {
    it(`Property 1: ${name} accepts iff string of ${min}..${max} characters`, () => {
      const lengthAround = fc
        .integer({ min: 0, max: max + 5 })
        .chain((n) => fc.string({ minLength: n, maxLength: n }));
      fc.assert(
        fc.property(fc.oneof(lengthAround, anyValue(min, max)), (v) => {
          expect(fn(v) === null).toBe(textRule(min, max)(v));
        }),
        RUNS,
      );
    });
  }
});

// ---- Property 2 ----

const num = fc.oneof(
  fc.integer({ min: -10, max: 140 }),
  fc.integer({ min: -2000, max: 5000 }),
  fc.double({ min: -10, max: 140 }),
  fc.constantFrom(NaN, Infinity, -Infinity, 0, 1, 127, 128),
);

const noteArb = fc.record({
  pitch: num,
  startTick: num,
  durationTick: num,
  velocity: num,
});

const seedNote = { pitch: 60, startTick: 480, durationTick: 480, velocity: 100 };

type Op =
  | { kind: 'add'; note: { pitch: number; startTick: number; durationTick: number; velocity: number } }
  | { kind: 'move'; dt: number; dp: number }
  | { kind: 'resize'; duration: number }
  | { kind: 'velocity'; velocity: number };

const opArb: fc.Arbitrary<Op> = fc.oneof(
  noteArb.map((note) => ({ kind: 'add' as const, note })),
  fc.record({ kind: fc.constant('move' as const), dt: num, dp: num }),
  fc.record({ kind: fc.constant('resize' as const), duration: num }),
  fc.record({ kind: fc.constant('velocity' as const), velocity: num }),
);

describe('Property 2: Store actions reject invalid notes and keep the project unchanged', () => {
  beforeEach(() => {
    newProject();
  });

  it('Property 2: rejected actions keep doc reference and version; accepted ones validate and bump version by 1', () => {
    fc.assert(
      fc.property(fc.array(opArb, { minLength: 1, maxLength: 8 }), (ops) => {
        newProject();
        const trackId = getState().doc.tracks.find((t) => t.type === 'melody')!.id;
        expect(addNote(trackId, seedNote).ok).toBe(true);
        for (const op of ops) {
          const before = getState();
          const noteId = before.doc.tracks.find((t) => t.id === trackId)!.notes[0]!.id;
          const result =
            op.kind === 'add'
              ? addNote(trackId, op.note)
              : op.kind === 'move'
                ? moveNotes(trackId, [noteId], op.dt, op.dp)
                : op.kind === 'resize'
                  ? resizeNote(trackId, noteId, op.duration)
                  : setVelocity(trackId, [noteId], op.velocity);
          const after = getState();
          if (result.ok) {
            expect(validateDocument(after.doc)).toBeNull();
            expect(after.meta.version).toBe(before.meta.version + 1);
          } else {
            expect(after.doc).toBe(before.doc);
            expect(after.meta.version).toBe(before.meta.version);
          }
        }
      }),
      RUNS,
    );
  });

  it('Property 2: direct mutation of the stored document throws', () => {
    addNote(getState().doc.tracks[1]!.id, seedNote);
    const { doc } = getState();
    expect(() => {
      doc.settings.bpm = 99;
    }).toThrow();
    expect(() => {
      doc.tracks[1]!.notes[0]!.pitch = 1;
    }).toThrow();
    expect(() => {
      doc.tracks.push(createTrack('lead'));
    }).toThrow();
    expect(getState().doc.settings.bpm).toBe(120);
  });
});

// ---- Property 5 ----

const flagsArb = fc.array(
  fc.record({ mute: fc.boolean(), solo: fc.boolean(), volume: fc.double({ min: 0, max: 1, noNaN: true }) }),
  { minLength: 1, maxLength: 16 },
);

const docFrom = (flags: { mute: boolean; solo: boolean; volume: number }[]): ProjectDocument => {
  const tracks = flags.map((f) => {
    const t = createTrack('lead');
    t.mixer = { volume: f.volume, mute: f.mute, solo: f.solo };
    return t;
  });
  return { schemaVersion: 1, settings: { bpm: 120, key: 0, scale: 'major', loop: { bars: 4, enabled: true } }, tracks };
};

describe('Property 5: Audible track selection follows mute and solo rules', () => {
  beforeEach(() => {
    newProject();
  });

  it('Property 5: audible tracks are exactly the unmuted ones, limited to soloed ones when any solo exists', () => {
    fc.assert(
      fc.property(flagsArb, (flags) => {
        const doc = docFrom(flags);
        const anySolo = flags.some((f) => f.solo);
        const expected = doc.tracks
          .filter((_t, i) => !flags[i]!.mute && (!anySolo || flags[i]!.solo))
          .map((t) => t.id);
        expect(selectAudibleTrackIds({ doc })).toEqual(expected);
      }),
      RUNS,
    );
  });

  it('Property 5: changing volume never changes the audible set; muting never changes stored volume', () => {
    const fourFlags = fc.array(fc.record({ mute: fc.boolean(), solo: fc.boolean() }), { minLength: 4, maxLength: 4 });
    fc.assert(
      fc.property(fourFlags, fc.array(fc.double({ min: 0, max: 1, noNaN: true }), { minLength: 4, maxLength: 4 }), (flags, vols) => {
        newProject();
        const ids = getState().doc.tracks.map((t) => t.id);
        ids.forEach((id, i) => {
          expect(setMute(id, flags[i]!.mute).ok).toBe(true);
          expect(setSolo(id, flags[i]!.solo).ok).toBe(true);
        });
        const audible = selectAudibleTrackIds(getState());
        ids.forEach((id, i) => expect(setVolume(id, vols[i]!).ok).toBe(true));
        expect(selectAudibleTrackIds(getState())).toEqual(audible);

        ids.forEach((id) => setMute(id, true));
        expect(getState().doc.tracks.map((t) => t.mixer.volume)).toEqual(vols);
        ids.forEach((id) => setMute(id, false));
        expect(getState().doc.tracks.map((t) => t.mixer.volume)).toEqual(vols);
      }),
      RUNS,
    );
  });
});
