// Property 10: Snapshot statistics are consistent with the Project.
// **Validates: Requirements 7.1, 7.2, 7.3, 7.5, 7.6, 7.7, 7.10**
//
// The expected values come from a small model written in this file with exact integer
// arithmetic. It does not call domain/snapshot.ts, so a bug there cannot hide in both places.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { validateSnapshot } from '../domain/snapshotSchema';
import type {
  CompositionSnapshot,
  DrumLane,
  DrumPattern,
  Layer,
  Note,
  PitchClass,
  ProjectDocument,
  Track,
  TrackType,
} from '../domain/types';
import { validateDocument } from '../domain/validation';
import { buildCompositionSnapshot } from './snapshot';

const TICKS_PER_BAR = 480 * 4;
const TICKS_PER_STEP = 120;
const STEPS_PER_BAR = 16;
const TYPES: TrackType[] = ['drums', 'bass', 'chords', 'melody', 'lead'];
const LANES: DrumLane[] = ['kick', 'snare', 'closed_hat', 'open_hat'];
const LAYERS: Layer[] = ['drums', 'bass', 'chords', 'melody'];

// ---------------------------------------------------------------------------------------------
// Generators
// ---------------------------------------------------------------------------------------------

// Every user-entered string starts with this marker. Nothing in a snapshot (numbers, track
// types, lane names, chord names) can contain a snowman, so finding it means text leaked.
const MARKER = '\u2603usr';
const userTextArb = (maxLength: number): fc.Arbitrary<string> =>
  fc.string({ maxLength: maxLength - MARKER.length }).map((s) => `${MARKER}${s}`);

const noteArb = (bars: number): fc.Arbitrary<Omit<Note, 'id'>> =>
  fc.record({
    pitch: fc.integer({ min: 0, max: 127 }),
    // Mostly on the 16th grid so notes stack into chords; some off-grid; some past the loop end.
    startTick: fc.oneof(
      fc.integer({ min: 0, max: (bars + 1) * STEPS_PER_BAR - 1 }).map((s) => s * TICKS_PER_STEP),
      fc.integer({ min: 0, max: (bars + 1) * TICKS_PER_BAR - 1 }),
    ),
    durationTick: fc.integer({ min: 1, max: 2 * TICKS_PER_BAR }),
    velocity: fc.integer({ min: 1, max: 127 }),
  });

const notesArb = (bars: number): fc.Arbitrary<Omit<Note, 'id'>[]> =>
  fc.oneof(
    { weight: 1, arbitrary: fc.constant<Omit<Note, 'id'>[]>([]) },
    { weight: 4, arbitrary: fc.array(noteArb(bars), { minLength: 1, maxLength: 24 }) },
  );

// 32 steps is P1 but valid in a document, so it is generated less often.
const drumPatternArb: fc.Arbitrary<DrumPattern> = fc
  .oneof({ weight: 3, arbitrary: fc.constant(16 as const) }, { weight: 1, arbitrary: fc.constant(32 as const) })
  .chain((stepCount) => {
    const laneArb = fc
      .uniqueArray(fc.integer({ min: 0, max: stepCount - 1 }), { maxLength: stepCount })
      .map((active) => {
        const row = Array<boolean>(stepCount).fill(false);
        for (const i of active) row[i] = true;
        return row;
      });
    return fc
      .record({ kick: laneArb, snare: laneArb, closed_hat: laneArb, open_hat: laneArb })
      .map((steps) => ({ stepCount, steps }));
  });

interface Sample {
  doc: ProjectDocument;
  projectName: string; // lives on StoredProject, not in the document
}

const sampleArb: fc.Arbitrary<Sample> = fc
  .record({
    bpm: fc.integer({ min: 40, max: 240 }),
    key: fc.integer({ min: 0, max: 11 }),
    scale: fc.constantFrom('major' as const, 'natural_minor' as const),
    bars: fc.integer({ min: 1, max: 8 }),
    loopEnabled: fc.boolean(),
  })
  .chain((s) =>
    fc
      .record({
        projectName: userTextArb(100),
        specs: fc.array(
          fc.record({
            type: fc.constantFrom(...TYPES),
            name: userTextArb(50),
            voicePreset: userTextArb(30),
            notes: notesArb(s.bars),
            pattern: fc.option(drumPatternArb, { nil: undefined }),
            mixer: fc.record({
              volume: fc.double({ min: 0, max: 1, noNaN: true }),
              mute: fc.boolean(),
              solo: fc.boolean(),
            }),
          }),
          { minLength: 1, maxLength: 16 },
        ),
      })
      .map(({ projectName, specs }): Sample => {
        const tracks = specs.map((t, i): Track => {
          const base: Track = {
            id: `trk-${i}`,
            name: t.name,
            type: t.type,
            voicePreset: t.voicePreset,
            mixer: t.mixer,
            notes: [],
          };
          if (t.type === 'drums') return t.pattern ? { ...base, drumPattern: t.pattern } : base;
          return { ...base, notes: t.notes.map((n, j) => ({ ...n, id: `n-${i}-${j}` })) };
        });
        const doc: ProjectDocument = {
          schemaVersion: 1,
          settings: {
            bpm: s.bpm,
            key: s.key as PitchClass,
            scale: s.scale,
            loop: { bars: s.bars, enabled: s.loopEnabled },
          },
          tracks,
        };
        return { doc, projectName };
      }),
  );

// ---------------------------------------------------------------------------------------------
// Independent model
// ---------------------------------------------------------------------------------------------

type TrackStats = CompositionSnapshot['tracks'][number];

/** num / den rounded to the nearest integer, halves up, for num >= 0 and den > 0 (integers). */
const roundHalfUp = (num: number, den: number): number => {
  const twice = 2 * num + den; // floor((2*num + den) / (2*den)) == floor(num/den + 1/2)
  return (twice - (twice % (2 * den))) / (2 * den);
};

function expectedTrackStats(t: Track, bars: number): TrackStats {
  const count = t.notes.length;
  if (count === 0) {
    return { type: t.type, noteCount: 0, lowestPitch: null, highestPitch: null, avgVelocity: null, notesPerBar: 0 };
  }
  const pitches = t.notes.map((n) => n.pitch).sort((a, b) => a - b);
  const velocitySum = t.notes.reduce((acc, n) => acc + n.velocity, 0);
  return {
    type: t.type,
    noteCount: count,
    lowestPitch: pitches[0]!,
    highestPitch: pitches[count - 1]!,
    avgVelocity: roundHalfUp(velocitySum, count),
    notesPerBar: roundHalfUp(100 * count, bars) / 100, // 2 decimal places
  };
}

/** Each active step repeats every stepCount steps, from step 0 to 16 * bars - 1. Union over drum tracks. */
function expectedDrumSteps(doc: ProjectDocument): Record<DrumLane, number[]> {
  const loopSteps = STEPS_PER_BAR * doc.settings.loop.bars;
  const out: Record<DrumLane, number[]> = { kick: [], snare: [], closed_hat: [], open_hat: [] };
  for (const lane of LANES) {
    const hits = new Set<number>();
    for (const t of doc.tracks) {
      if (t.type !== 'drums' || !t.drumPattern) continue;
      const { stepCount, steps } = t.drumPattern;
      steps[lane].forEach((on, s) => {
        if (on) for (let i = s; i < loopSteps; i += stepCount) hits.add(i);
      });
    }
    out[lane] = [...hits].sort((a, b) => a - b);
  }
  return out;
}

/** A layer is present when a Track of that type has a note (drums: a hit inside the loop). */
function expectedMissingLayers(doc: ProjectDocument, drumSteps: Record<DrumLane, number[]>): Layer[] {
  const present = new Set<string>();
  if (LANES.some((l) => drumSteps[l].length > 0)) present.add('drums');
  for (const t of doc.tracks) if (t.type !== 'drums' && t.notes.length > 0) present.add(t.type);
  return LAYERS.filter((l) => !present.has(l));
}

/** Distinct pitch classes of chords-Track notes that overlap each bar. Fewer than 3 cannot form a triad. */
function chordPitchClassesPerBar(doc: ProjectDocument): number[] {
  const chordNotes = doc.tracks.filter((t) => t.type === 'chords').flatMap((t) => t.notes);
  const out: number[] = [];
  for (let b = 0; b < doc.settings.loop.bars; b++) {
    const start = b * TICKS_PER_BAR;
    const end = start + TICKS_PER_BAR;
    const pcs = new Set(
      chordNotes.filter((n) => n.startTick < end && n.startTick + n.durationTick > start).map((n) => n.pitch % 12),
    );
    out.push(pcs.size);
  }
  return out;
}

const sorted = <T>(xs: readonly T[]): T[] => [...xs].sort();

// ---------------------------------------------------------------------------------------------
// Properties
// ---------------------------------------------------------------------------------------------

describe('Property 10: Snapshot statistics are consistent with the Project (Req 7.1-7.3, 7.5-7.7, 7.10)', () => {
  it('Property 10: settings, per-track stats, drum steps and missing layers match a recount, and the snapshot validates', () => {
    fc.assert(
      fc.property(sampleArb, ({ doc }) => {
        expect(validateDocument(doc)).toBeNull(); // the property is about valid Projects
        const bars = doc.settings.loop.bars;
        const snap = buildCompositionSnapshot(doc);

        // Req 7.2: project-level values
        expect(snap.bpm).toBe(doc.settings.bpm);
        expect(snap.key).toBe(doc.settings.key);
        expect(snap.scale).toBe(doc.settings.scale);
        expect(snap.loopBars).toBe(bars);

        // Req 7.2, 7.3: one summary per Track, in Track order; empty Tracks give 0 and nulls
        expect(snap.tracks).toEqual(doc.tracks.map((t) => expectedTrackStats(t, bars)));
        for (const t of snap.tracks) {
          if (t.avgVelocity !== null) {
            expect(t.avgVelocity).toBeGreaterThanOrEqual(1);
            expect(t.avgVelocity).toBeLessThanOrEqual(127);
          }
        }

        // Req 7.5: active steps expanded across the loop, ascending
        const drumSteps = expectedDrumSteps(doc);
        expect(snap.drumSteps).toEqual(drumSteps);

        // Req 7.6: exactly the layer types with no notes
        expect(sorted(snap.missingLayers)).toEqual(sorted(expectedMissingLayers(doc, drumSteps)));

        // Chord list: one entry per Bar, and [] where the chords Tracks cannot form a triad
        expect(snap.chordsPerBar).toHaveLength(bars);
        chordPitchClassesPerBar(doc).forEach((pcCount, b) => {
          if (pcCount < 3) expect(snap.chordsPerBar[b]).toEqual([]);
        });

        // Req 7.7: serializable and schema-valid
        expect(validateSnapshot(snap)).toBeNull();
        expect(validateSnapshot(JSON.parse(JSON.stringify(snap)))).toBeNull();
      }),
      { numRuns: 200 },
    );
  });

  it('Property 10: no Project name, Track name or other user text appears in the serialized snapshot', () => {
    fc.assert(
      fc.property(sampleArb, ({ doc, projectName }) => {
        const json = JSON.stringify(buildCompositionSnapshot(doc));
        expect(json).not.toContain(MARKER);
        const userTexts = [projectName, ...doc.tracks.flatMap((t) => [t.name, t.voicePreset])];
        for (const text of userTexts) {
          expect(json).not.toContain(text);
          expect(json).not.toContain(JSON.stringify(text).slice(1, -1)); // JSON-escaped form
        }
      }),
      { numRuns: 200 },
    );
  });

  it('Property 10: building takes under 200 ms for 8 Tracks and 4 Bars with many notes (median of 9 runs)', () => {
    const bars = 4;
    const steps = STEPS_PER_BAR * bars;
    const allOn = () => Array<boolean>(STEPS_PER_BAR).fill(true);
    const tracks: Track[] = [
      {
        id: 'perf-drums',
        name: `${MARKER}drums`,
        type: 'drums',
        voicePreset: 'default',
        mixer: { volume: 0.8, mute: false, solo: false },
        notes: [],
        drumPattern: {
          stepCount: 16,
          steps: { kick: allOn(), snare: allOn(), closed_hat: allOn(), open_hat: allOn() },
        },
      },
    ];
    const noteTypes: TrackType[] = ['chords', 'chords', 'bass', 'bass', 'melody', 'melody', 'lead'];
    noteTypes.forEach((type, k) => {
      const notes: Note[] = [];
      // 4 stacked notes on every 16th step: 256 notes per Track, 1,792 in total.
      for (let s = 0; s < steps; s++) {
        for (let v = 0; v < 4; v++) {
          notes.push({
            id: `perf-${k}-${s}-${v}`,
            pitch: 36 + ((s * 5 + v * 4 + k) % 60),
            startTick: s * TICKS_PER_STEP,
            durationTick: TICKS_PER_STEP * (1 + ((s + v) % 8)),
            velocity: 1 + ((s * 7 + v * 13 + k) % 127),
          });
        }
      }
      tracks.push({
        id: `perf-${k}`,
        name: `${MARKER}${type}-${k}`,
        type,
        voicePreset: 'default',
        mixer: { volume: 0.8, mute: false, solo: false },
        notes,
      });
    });
    const doc: ProjectDocument = {
      schemaVersion: 1,
      settings: { bpm: 120, key: 0, scale: 'major', loop: { bars, enabled: true } },
      tracks,
    };
    expect(validateDocument(doc)).toBeNull();
    expect(tracks).toHaveLength(8);

    buildCompositionSnapshot(doc); // warm-up, not measured
    const timings: number[] = [];
    let snap: CompositionSnapshot | undefined;
    for (let r = 0; r < 9; r++) {
      const t0 = performance.now();
      snap = buildCompositionSnapshot(doc);
      timings.push(performance.now() - t0);
    }
    timings.sort((a, b) => a - b);
    const median = timings[Math.floor(timings.length / 2)]!;
    expect(median).toBeLessThan(200);

    // The timed result is a real, valid snapshot with the expected stats.
    expect(snap).toBeDefined();
    expect(validateSnapshot(snap)).toBeNull();
    expect(snap?.tracks).toEqual(doc.tracks.map((t) => expectedTrackStats(t, bars)));
  });
});
