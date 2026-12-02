// Builds the CompositionSnapshot sent to the AI (Req 7). Pure and synchronous.
// domain may not import theory, so the chord detector is injected. store/snapshot.ts wires it.
// The snapshot carries no Track names, project names or free text (Req 7.10).
import type {
  ChordName,
  CompositionSnapshot,
  DrumLane,
  Layer,
  Note,
  PitchClass,
  ProjectDocument,
  ScaleId,
} from './types';

export type ChordDetector = (
  notes: Note[],
  bars: number,
  key: PitchClass,
  scale: ScaleId,
) => ChordName[][];

const DRUM_LANES: DrumLane[] = ['kick', 'snare', 'closed_hat', 'open_hat'];
const LAYERS: Layer[] = ['drums', 'bass', 'chords', 'melody'];
const STEPS_PER_BAR = 16;

export function buildSnapshot(doc: ProjectDocument, detect: ChordDetector): CompositionSnapshot {
  const { bpm, key, scale, loop } = doc.settings;
  const bars = loop.bars;

  const tracks = doc.tracks.map((t) => {
    const count = t.notes.length;
    let lo: number | null = null;
    let hi: number | null = null;
    let sum = 0;
    for (const n of t.notes) {
      if (lo === null || n.pitch < lo) lo = n.pitch;
      if (hi === null || n.pitch > hi) hi = n.pitch;
      sum += n.velocity;
    }
    return {
      type: t.type,
      noteCount: count,
      lowestPitch: lo,
      highestPitch: hi,
      avgVelocity: count === 0 ? null : Math.round(sum / count),
      notesPerBar: Math.round((count / bars) * 100) / 100,
    };
  });

  const chordNotes = doc.tracks.filter((t) => t.type === 'chords').flatMap((t) => t.notes);
  const chordsPerBar = detect(chordNotes, bars, key, scale);

  const drumSteps: Record<DrumLane, number[]> = { kick: [], snare: [], closed_hat: [], open_hat: [] };
  const total = STEPS_PER_BAR * bars;
  for (const lane of DRUM_LANES) {
    for (let i = 0; i < total; i++) {
      const active = doc.tracks.some((t) => {
        if (t.type !== 'drums' || !t.drumPattern) return false;
        const p = t.drumPattern;
        return p.steps[lane][i % p.stepCount] === true;
      });
      if (active) drumSteps[lane].push(i);
    }
  }

  const missingLayers = LAYERS.filter((layer) =>
    layer === 'drums'
      ? DRUM_LANES.every((l) => drumSteps[l].length === 0)
      : !doc.tracks.some((t) => t.type === layer && t.notes.length > 0),
  );

  return { snapshotVersion: 1, bpm, key, scale, loopBars: bars, tracks, chordsPerBar, drumSteps, missingLayers };
}
