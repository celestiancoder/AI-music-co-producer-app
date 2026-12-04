// Feature: ai-music-co-producer, Property 6: Each hit is scheduled exactly once per loop pass.
// **Validates: Requirements 2.4, 2.5, 5.5, 5.12**
//
// Design statement: for any Project and loop length, the set of hits produced by walking all
// 16th-step windows of one loop pass contains every note and every active drum step in an audible
// Track exactly once, all hit ticks are in [0, loopTicks), and a hit at the loop end tick is never
// produced; after changing a step or note, the next pass reflects the change.
//
// Tone.js is mocked: the Transport is a fake that hands back the repeat callback, and the voices
// are recorders. No audio is produced.
import fc from 'fast-check';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { barTicks, secondsToTicks, stepTicks, ticksToSeconds } from '../domain/ticks';
import type { DrumLane, DrumPattern, Note, NoteDraft, ProjectDocument, Track, TrackType } from '../domain/types';
import type { DocState } from '../store/selectors';
import type { Voices } from './voices';

type RepeatCallback = (time: number) => void;

const mocks = vi.hoisted(() => ({
  transport: {
    scheduleRepeat: vi.fn<(cb: RepeatCallback, interval: string, start: number) => number>(() => 1),
    clear: vi.fn<(id: number) => void>(),
    getTicksAtTime: vi.fn<(time: number) => number>(() => 0),
  },
}));

vi.mock('tone', () => ({ getTransport: () => mocks.transport }));

import { addNote, deleteNotes, loadProject, moveNotes, toggleStep } from '../store/actions';
import { getState } from '../store/projectStore';
import { DRUM_VELOCITY, createScheduler, hitsInWindow } from './scheduler';

const RUNS = { numRuns: 200 };
/** Each property walks every window of several passes 200 times; give it room on slow machines. */
const TIMEOUT_MS = 30_000;
const LANES: readonly DrumLane[] = ['kick', 'snare', 'closed_hat', 'open_hat'];
const TYPES: readonly TrackType[] = ['drums', 'bass', 'chords', 'melody', 'lead'];
const MELODIC: readonly TrackType[] = ['bass', 'chords', 'melody', 'lead'];

// ---------------------------------------------------------------- generators

/** Note starts anywhere up to one bar past the loop, on and off the grid, plus the loop edges. */
const startTickArb = (bars: number): fc.Arbitrary<number> => {
  const loopTicks = bars * barTicks;
  return fc.oneof(
    fc.integer({ min: 0, max: loopTicks + barTicks }),
    fc.integer({ min: 0, max: (bars + 1) * 16 }).map((s) => s * stepTicks),
    fc.constantFrom(0, stepTicks - 1, loopTicks - stepTicks, loopTicks - 1, loopTicks, loopTicks + 1),
  );
};

const noteDraftArb = (bars: number): fc.Arbitrary<NoteDraft> =>
  fc.record({
    pitch: fc.integer({ min: 0, max: 127 }),
    startTick: startTickArb(bars),
    durationTick: fc.integer({ min: 1, max: 2 * barTicks }),
    velocity: fc.integer({ min: 1, max: 127 }),
  });

const patternArb: fc.Arbitrary<DrumPattern> = fc.constantFrom<16 | 32>(16, 32).chain((stepCount) => {
  const lane = fc.array(fc.boolean(), { minLength: stepCount, maxLength: stepCount });
  return fc
    .record({ kick: lane, snare: lane, closed_hat: lane, open_hat: lane })
    .map((steps) => ({ stepCount, steps }));
});

interface TrackSpec {
  type: TrackType;
  notes: NoteDraft[];
  pattern: DrumPattern | undefined;
  mute: boolean;
  solo: boolean;
}

const trackSpecArb = (
  bars: number,
  type: fc.Arbitrary<TrackType>,
  pattern: fc.Arbitrary<DrumPattern | undefined>,
  flag: fc.Arbitrary<boolean>,
): fc.Arbitrary<TrackSpec> =>
  fc.record({
    type,
    notes: fc.array(noteDraftArb(bars), { maxLength: 24 }),
    pattern,
    mute: flag,
    solo: flag,
  });

function buildDoc(bpm: number, bars: number, specs: TrackSpec[]): ProjectDocument {
  const tracks = specs.map((s, i): Track => {
    const isDrums = s.type === 'drums';
    const track: Track = {
      id: `track-${i}`,
      name: `Track ${i}`,
      type: s.type,
      voicePreset: 'default',
      mixer: { volume: 0.8, mute: s.mute, solo: s.solo },
      notes: isDrums ? [] : s.notes.map((n, j) => ({ ...n, id: `n-${i}-${j}` })),
    };
    if (isDrums && s.pattern) track.drumPattern = s.pattern;
    return track;
  });
  return { schemaVersion: 1, settings: { bpm, key: 0, scale: 'major', loop: { bars, enabled: true } }, tracks };
}

/** Any Project: 1 to 16 Tracks of any type, random mute and solo, drums with or without a pattern. */
const docArb: fc.Arbitrary<ProjectDocument> = fc
  .record({ bpm: fc.integer({ min: 40, max: 240 }), bars: fc.integer({ min: 1, max: 8 }) })
  .chain(({ bpm, bars }) =>
    fc
      .array(
        trackSpecArb(bars, fc.constantFrom(...TYPES), fc.option(patternArb, { nil: undefined, freq: 8 }), fc.boolean()),
        { minLength: 1, maxLength: 16 },
      )
      .map((specs) => buildDoc(bpm, bars, specs)),
  );

/**
 * A Project for the live-edit test: always one drums Track with a pattern and one melodic Track,
 * plus up to 4 more. Mute and solo are rarer so most edits land on an audible Track.
 */
const editableDocArb: fc.Arbitrary<ProjectDocument> = fc
  .record({ bpm: fc.integer({ min: 40, max: 240 }), bars: fc.integer({ min: 1, max: 8 }) })
  .chain(({ bpm, bars }) => {
    const rare = fc.constantFrom(false, false, false, true);
    return fc
      .tuple(
        trackSpecArb(bars, fc.constant<TrackType>('drums'), patternArb, rare),
        trackSpecArb(bars, fc.constantFrom(...MELODIC), fc.constant(undefined), rare),
        fc.array(trackSpecArb(bars, fc.constantFrom(...TYPES), patternArb, rare), { maxLength: 4 }),
      )
      .map(([d, m, rest]) => buildDoc(bpm, bars, [d, m, ...rest]));
  });

type EditOp =
  | { kind: 'toggle'; at: number; track: number; lane: DrumLane; step: number }
  | { kind: 'add'; at: number; track: number; note: NoteDraft }
  | { kind: 'delete'; at: number; track: number; note: number }
  | { kind: 'move'; at: number; track: number; note: number; dt: number };

/** `at` is the window index in the pass where the edit happens (taken modulo the step count). */
const editOpArb = (bars: number): fc.Arbitrary<EditOp> =>
  fc.oneof(
    fc.record({
      kind: fc.constant('toggle' as const),
      at: fc.nat(),
      track: fc.nat(),
      lane: fc.constantFrom(...LANES),
      step: fc.nat({ max: 31 }),
    }),
    fc.record({ kind: fc.constant('add' as const), at: fc.nat(), track: fc.nat(), note: noteDraftArb(bars) }),
    fc.record({ kind: fc.constant('delete' as const), at: fc.nat(), track: fc.nat(), note: fc.nat() }),
    fc.record({
      kind: fc.constant('move' as const),
      at: fc.nat(),
      track: fc.nat(),
      note: fc.nat(),
      dt: fc.integer({ min: -2 * barTicks, max: 2 * barTicks }),
    }),
  );

// ---------------------------------------------------------------- independent model of one pass

type ModelHit =
  | { trackId: string; trackType: TrackType; kind: 'note'; tick: number; note: Note }
  | { trackId: string; trackType: TrackType; kind: 'drum'; tick: number; lane: DrumLane };

const loopTicksOf = (doc: ProjectDocument): number => doc.settings.loop.bars * barTicks;

/**
 * What one loop pass should contain, written from the spec rather than from the scheduler:
 * notes with startTick in [0, loopTicks), and drum step s of lane l at every loop tick T with
 * (T / 120) % stepCount === s. With `audibleOnly`, mute and solo rules are applied (Req 5.2).
 */
function modelPass(doc: ProjectDocument, audibleOnly: boolean): ModelHit[] {
  const loopTicks = loopTicksOf(doc);
  const anySolo = doc.tracks.some((t) => t.mixer.solo);
  const out: ModelHit[] = [];
  for (const t of doc.tracks) {
    if (audibleOnly && (t.mixer.mute || (anySolo && !t.mixer.solo))) continue;
    const base = { trackId: t.id, trackType: t.type };
    if (t.type === 'drums') {
      const p = t.drumPattern;
      if (!p) continue;
      for (let tick = 0; tick < loopTicks; tick += stepTicks) {
        const step = (tick / stepTicks) % p.stepCount;
        for (const lane of LANES) if (p.steps[lane][step]) out.push({ ...base, kind: 'drum', tick, lane });
      }
    } else {
      for (const n of t.notes) if (n.startTick < loopTicks) out.push({ ...base, kind: 'note', tick: n.startTick, note: n });
    }
  }
  return out;
}

/** Key for what the voices receive (they do not see note ids). */
const voiceKey = (h: ModelHit): string =>
  h.kind === 'drum'
    ? `${h.trackId}|drum|${h.lane}|v${DRUM_VELOCITY}@${h.tick}`
    : `${h.trackId}|note|${h.trackType}|p${h.note.pitch}|d${h.note.durationTick}|v${h.note.velocity}@${h.tick}`;

const sorted = (keys: string[]): string[] => [...keys].sort();

// ---------------------------------------------------------------- fake Transport harness

interface Fired {
  key: string;
  /** Hit time converted back to absolute Transport ticks. */
  hitAbs: number;
}

/**
 * Starts a scheduler on the fake Transport and returns `fire(abs)`, which runs the repeat
 * callback for the window that starts at absolute Transport tick `abs` and returns the hits the
 * voices received. `wraps` chooses whether getTicksAtTime reports looped or ever-growing ticks.
 */
function startScheduler(getDoc: () => DocState, wraps: boolean): (abs: number) => Fired[] {
  mocks.transport.scheduleRepeat.mockClear();
  mocks.transport.getTicksAtTime.mockImplementation((time: number) => {
    const { doc } = getDoc();
    const ticks = secondsToTicks(time, doc.settings.bpm);
    return wraps ? ticks % loopTicksOf(doc) : ticks;
  });

  let fired: Fired[] = [];
  const bpmNow = () => getDoc().doc.settings.bpm;
  const voicesFor = (track: Track): Pick<Voices, 'triggerNote' | 'triggerDrum'> => ({
    triggerNote(trackType, pitch, durationSeconds, time, velocity) {
      const hitAbs = secondsToTicks(time, bpmNow());
      const d = secondsToTicks(durationSeconds, bpmNow());
      fired.push({ hitAbs, key: `${track.id}|note|${trackType}|p${pitch}|d${d}|v${velocity}@` });
    },
    triggerDrum(lane, time, velocity) {
      const hitAbs = secondsToTicks(time, bpmNow());
      fired.push({ hitAbs, key: `${track.id}|drum|${lane}|v${velocity}@` });
    },
  });

  const scheduler = createScheduler({ getState: getDoc, voices: voicesFor });
  scheduler.onPlay();
  expect(mocks.transport.scheduleRepeat).toHaveBeenCalledTimes(1);
  const [cb, interval, start] = mocks.transport.scheduleRepeat.mock.calls[0]!;
  expect([interval, start]).toEqual([`${stepTicks}i`, 0]);

  return (abs: number) => {
    fired = [];
    cb(ticksToSeconds(abs, bpmNow()));
    const loopTicks = loopTicksOf(getDoc().doc);
    return fired.map((f) => {
      // every hit lands inside the window that scheduled it
      expect(f.hitAbs - abs).toBeGreaterThanOrEqual(0);
      expect(f.hitAbs - abs).toBeLessThan(stepTicks);
      return { ...f, key: `${f.key}${f.hitAbs % loopTicks}` };
    });
  };
}

/** Fires every window of one pass that starts at absolute tick `passStart`. */
function walkPass(fire: (abs: number) => Fired[], passStart: number, loopTicks: number): string[] {
  const keys: string[] = [];
  for (let k = 0; k < loopTicks / stepTicks; k++) keys.push(...fire(passStart + k * stepTicks).map((f) => f.key));
  return keys;
}

// ---------------------------------------------------------------- tests

describe('Property 6: Each hit is scheduled exactly once per loop pass', () => {
  beforeEach(() => {
    mocks.transport.scheduleRepeat.mockReset().mockReturnValue(1);
    mocks.transport.clear.mockReset();
    mocks.transport.getTicksAtTime.mockReset().mockReturnValue(0);
  });

  it('Property 6: walking the 16th windows of one pass (from any start) gives every in-loop note and active step exactly once', () => {
    fc.assert(
      fc.property(docArb, fc.nat(), fc.integer({ min: 0, max: stepTicks - 1 }), fc.boolean(), (doc, startStep, jitter, aligned) => {
        const loopTicks = loopTicksOf(doc);
        const loopSteps = loopTicks / stepTicks;
        // a pass may start anywhere: on a step boundary (the real Transport) or off the grid
        const phase = (startStep % loopSteps) * stepTicks + (aligned ? 0 : jitter);

        const got: string[] = [];
        for (let k = 0; k < loopSteps; k++) {
          const start = phase + k * stepTicks;
          for (const track of doc.tracks) {
            for (const hit of hitsInWindow(track, start, start + stepTicks, loopTicks)) {
              expect(hit.offsetTicks).toBeGreaterThanOrEqual(0);
              expect(hit.offsetTicks).toBeLessThan(stepTicks);
              const tick = (start + hit.offsetTicks) % loopTicks; // in [0, loopTicks)
              if (hit.kind === 'note') {
                // the note really starts at this loop tick, so it is never at or past the loop end
                expect(hit.note.startTick).toBe(tick);
                expect(hit.note.startTick).toBeLessThan(loopTicks);
                got.push(`${track.id}|note|${hit.note.id}@${tick}`);
              } else {
                expect(tick % stepTicks).toBe(0);
                got.push(`${track.id}|drum|${hit.lane}@${tick}`);
              }
            }
          }
        }

        const want = modelPass(doc, false).map((h) =>
          h.kind === 'note' ? `${h.trackId}|note|${h.note.id}@${h.tick}` : `${h.trackId}|drum|${h.lane}@${h.tick}`,
        );
        expect(sorted(got)).toEqual(sorted(want)); // multiset equality: nothing missing, nothing twice
      }),
      RUNS,
    );
  }, TIMEOUT_MS);

  it('Property 6: the Transport callback triggers each audible hit once per pass, over several passes', () => {
    fc.assert(
      fc.property(docArb, fc.nat(), fc.integer({ min: 1, max: 3 }), fc.boolean(), (doc, startStep, passes, wraps) => {
        const loopTicks = loopTicksOf(doc);
        const state: DocState = { doc };
        const fire = startScheduler(() => state, wraps);
        const want = sorted(modelPass(doc, true).map(voiceKey));
        // play can start on any 16th step (for example after pause); a pass is one full loop from there
        const phase = (startStep % (loopTicks / stepTicks)) * stepTicks;
        for (let p = 0; p < passes; p++) {
          expect(sorted(walkPass(fire, phase + p * loopTicks, loopTicks))).toEqual(want);
        }
      }),
      RUNS,
    );
  }, TIMEOUT_MS);

  it('Property 6: step and note edits during playback are heard on their next occurrence, and the next pass matches the edited Project', () => {
    fc.assert(
      fc.property(
        editableDocArb.chain((doc) =>
          fc.tuple(
            fc.constant(doc),
            fc.array(editOpArb(doc.settings.loop.bars), { minLength: 1, maxLength: 6 }),
            fc.nat(),
            fc.boolean(),
          ),
        ),
        ([doc, edits, startStep, wraps]) => {
          const loaded = loadProject({
            id: 'p-prop6',
            name: 'Property 6',
            revision: 0,
            createdAt: '2024-01-01T00:00:00.000Z',
            updatedAt: '2024-01-01T00:00:00.000Z',
            document: JSON.parse(JSON.stringify(doc)) as ProjectDocument,
          });
          expect(loaded.ok).toBe(true);

          const loopTicks = loopTicksOf(doc);
          const loopSteps = loopTicks / stepTicks;
          const phase = (startStep % loopSteps) * stepTicks;
          const fire = startScheduler(getState, wraps); // the real Project_Store, read through getState

          // pass 1: untouched Project
          expect(sorted(walkPass(fire, phase, loopTicks))).toEqual(sorted(modelPass(getState().doc, true).map(voiceKey)));

          // pass 2: edits land between windows; every window plays what the store holds right then
          const passStart = phase + loopTicks;
          for (let k = 0; k < loopSteps; k++) {
            for (const op of edits) if (op.at % loopSteps === k) applyEdit(op);
            const abs = passStart + k * stepTicks;
            const winLoop = abs % loopTicks;
            const want = modelPass(getState().doc, true)
              .filter((h) => h.tick >= winLoop && h.tick < winLoop + stepTicks)
              .map(voiceKey);
            expect(sorted(fire(abs).map((f) => f.key))).toEqual(sorted(want));
          }

          // pass 3: no more edits; the whole pass reflects the edited Project, each hit once
          const after = sorted(modelPass(getState().doc, true).map(voiceKey));
          expect(sorted(walkPass(fire, phase + 2 * loopTicks, loopTicks))).toEqual(after);
        },
      ),
      RUNS,
    );
  }, TIMEOUT_MS);
});

/** Applies one edit through the named store actions, as the drum grid and piano roll do. */
function applyEdit(op: EditOp): void {
  const tracks = getState().doc.tracks;
  if (op.kind === 'toggle') {
    const drums = tracks.filter((t) => t.type === 'drums' && t.drumPattern);
    const t = drums[op.track % drums.length]!;
    expect(toggleStep(t.id, op.lane, op.step % t.drumPattern!.stepCount).ok).toBe(true);
    return;
  }
  const melodic = tracks.filter((t) => t.type !== 'drums');
  const t = melodic[op.track % melodic.length]!;
  if (op.kind === 'add') {
    expect(addNote(t.id, op.note).ok).toBe(true);
    return;
  }
  if (t.notes.length === 0) return;
  const n = t.notes[op.note % t.notes.length]!;
  if (op.kind === 'delete') {
    expect(deleteNotes(t.id, [n.id]).ok).toBe(true);
  } else {
    expect(moveNotes(t.id, [n.id], Math.max(-n.startTick, op.dt), 0).ok).toBe(true);
  }
}
