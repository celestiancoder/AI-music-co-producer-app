// Chord detection for the composition snapshot (Req 7.4). Pure: imports only domain and theory.
import type { ChordName, Note, PitchClass, ScaleId } from '../domain/types';
import { barTicks } from '../domain/ticks';
import { diatonicTriads, PITCH_CLASS_NAMES } from './chords';

/**
 * Rules:
 * 1. A bar is cut into segments at the bar start and at every note onset inside the bar.
 * 2. For each segment, the pitch classes of all notes sounding at the segment start are collected.
 * 3. A chord matches when the pitch classes contain all three tones of a triad. Extra tones
 *    (sevenths, doubled notes) are allowed. Fewer than three distinct pitch classes give no chord.
 * 4. Diatonic triads of the key and scale are tried first, in degree order. Among the candidates
 *    in the same group, the triad whose root is the lowest sounding note wins.
 * 5. Fallback for non-diatonic stacks: any major, minor or diminished triad on any root, again
 *    preferring the lowest sounding note as root.
 * 6. Each bar lists its chord names in time order. Repeats of the same name in a row are merged.
 *    A bar with no detected chord is `[]`.
 */

type Quality = readonly [string, number, number];
const QUALITIES: readonly Quality[] = [
  ['', 4, 7],
  ['m', 3, 7],
  ['dim', 3, 6],
];

const pc = (n: number): PitchClass => (((n % 12) + 12) % 12) as PitchClass;

interface Candidate {
  name: string;
  root: PitchClass;
  tones: number[];
}

const fallbackCandidates = (): Candidate[] => {
  const out: Candidate[] = [];
  for (let root = 0; root < 12; root++) {
    for (const [suffix, third, fifth] of QUALITIES) {
      out.push({
        name: `${PITCH_CLASS_NAMES[root]}${suffix}`,
        root: root as PitchClass,
        tones: [root, pc(root + third), pc(root + fifth)],
      });
    }
  }
  return out;
};

const FALLBACK = fallbackCandidates();

function matchChord(sounding: Note[], diatonic: Candidate[]): ChordName | null {
  const pcs = new Set(sounding.map((n) => pc(n.pitch)));
  if (pcs.size < 3) return null;
  let lowest = sounding[0] as Note;
  for (const n of sounding) if (n.pitch < lowest.pitch) lowest = n;
  const bass = pc(lowest.pitch);
  for (const group of [diatonic, FALLBACK]) {
    const hits = group.filter((c) => c.tones.every((t) => pcs.has(t as PitchClass)));
    if (hits.length > 0) return (hits.find((c) => c.root === bass) ?? (hits[0] as Candidate)).name;
  }
  return null;
}

export function detectChordsPerBar(
  notes: Note[],
  bars: number,
  key: PitchClass,
  scale: ScaleId,
): ChordName[][] {
  const diatonic: Candidate[] = diatonicTriads(key, scale).map((t) => ({
    name: t.name,
    root: t.root,
    tones: [...t.tones],
  }));
  const result: ChordName[][] = [];
  for (let bar = 0; bar < bars; bar++) {
    const start = bar * barTicks;
    const end = start + barTicks;
    const inBar = notes.filter((n) => n.startTick < end && n.startTick + n.durationTick > start);
    const cuts = new Set<number>([start]);
    for (const n of inBar) if (n.startTick > start) cuts.add(n.startTick);
    const names: ChordName[] = [];
    for (const t of [...cuts].sort((a, b) => a - b)) {
      const sounding = inBar.filter((n) => n.startTick <= t && n.startTick + n.durationTick > t);
      const name = matchChord(sounding, diatonic);
      if (name !== null && names[names.length - 1] !== name) names.push(name);
    }
    result.push(names);
  }
  return result;
}
