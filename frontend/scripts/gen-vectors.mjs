// Regenerates shared/test-vectors/{prng,in_scale,chords,detect,progression,bass}.json from the
// TypeScript theory library. Run: `npm run gen:vectors` (from frontend/). Do not hand-edit the JSON.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = resolve(here, '../../shared/test-vectors');
mkdirSync(outDir, { recursive: true });

// Load the TypeScript sources through Vite so no separate TS runner is needed.
const server = await createServer({
  root: resolve(here, '..'),
  server: { middlewareMode: true, hmr: false, watch: null },
  appType: 'custom',
  logLevel: 'error',
  configFile: false,
});

try {
  const { createRng } = await server.ssrLoadModule('/src/theory/prng.ts');
  const { isInScale } = await server.ssrLoadModule('/src/theory/scales.ts');
  const { diatonicTriad } = await server.ssrLoadModule('/src/theory/chords.ts');
  const { generateProgression } = await server.ssrLoadModule('/src/theory/progression.ts');
  const { generateBassline } = await server.ssrLoadModule('/src/theory/bass.ts');

  const KEYS = Array.from({ length: 12 }, (_, i) => i);
  const SCALES = ['major', 'natural_minor'];

  const write = (file, description, vectors) => {
    writeFileSync(resolve(outDir, file), `${JSON.stringify({ description, vectors }, null, 2)}\n`);
    console.log(`wrote ${file} (${vectors.length} vectors)`);
  };

  // (a) PRNG: first 20 floats per seed.
  const seeds = [0, 1, 42, 12345, 4294967295];
  write(
    'prng.json',
    'createRng(seed): first 20 outputs of next() (mulberry32). Input fn is "next".',
    seeds.map((seed) => {
      const rng = createRng(seed);
      return {
        name: `prng seed ${seed} first 20 next() values`,
        input: { seed, count: 20 },
        expected: Array.from({ length: 20 }, () => rng.next()),
      };
    }),
  );

  // (b) In-scale: sorted in-scale pitch classes per (key, scale), plus explicit pitch examples.
  const inScale = [];
  for (const scale of SCALES) {
    for (const key of KEYS) {
      const pitchClasses = [];
      for (let pc = 0; pc < 12; pc++) if (isInScale(60 + pc, key, scale)) pitchClasses.push(pc);
      inScale.push({
        name: `in-scale pitch classes, key ${key} ${scale}`,
        input: { key, scale },
        expected: { pitchClasses },
      });
    }
  }
  for (const [pitch, key, scale] of [
    [60, 0, 'major'], [61, 0, 'major'], [0, 0, 'major'], [127, 0, 'major'],
    [69, 9, 'natural_minor'], [70, 9, 'natural_minor'], [66, 6, 'major'], [67, 6, 'major'],
    [11, 11, 'natural_minor'], [127, 7, 'natural_minor'],
  ]) {
    inScale.push({
      name: `isInScale pitch ${pitch} key ${key} ${scale}`,
      input: { pitch, key, scale },
      expected: isInScale(pitch, key, scale),
    });
  }
  write(
    'in_scale.json',
    'Scale membership. Vectors with only key+scale list the in-scale pitch classes (must match isInScale for every pitch 0..127, via pitch mod 12). Vectors with pitch are single checks.',
    inScale,
  );

  // (c) Diatonic triads.
  const chords = [];
  for (const scale of SCALES) {
    for (const key of KEYS) {
      for (let degree = 0; degree < 7; degree++) {
        const t = diatonicTriad(key, scale, degree);
        chords.push({
          name: `triad key ${key} ${scale} degree ${degree}`,
          input: { key, scale, degree },
          expected: { root: t.root, quality: t.quality, tones: t.tones, name: t.name },
        });
      }
    }
  }
  write('chords.json', 'Diatonic triad per degree 0..6: root, quality, tones and name.', chords);

  // (d) Informational generator outputs (the Python generator may differ).
  const cases = [
    { key: 0, scale: 'major', bars: 4, seed: 1, variant: 0 },
    { key: 7, scale: 'major', bars: 4, seed: 42, variant: 4 },
    { key: 9, scale: 'natural_minor', bars: 4, seed: 7, variant: 0 },
    { key: 2, scale: 'natural_minor', bars: 2, seed: 12345, variant: 5 },
  ];
  write(
    'progression.json',
    'Informational: generateProgression output for explicit params. required=false.',
    cases.map((p) => ({
      name: `progression key ${p.key} ${p.scale} bars ${p.bars} seed ${p.seed} variant ${p.variant}`,
      required: false,
      input: p,
      expected: generateProgression(p),
    })),
  );
  const bassCases = [
    { key: 0, scale: 'major', bars: 2, seed: 1, variant: 0 },
    { key: 5, scale: 'major', bars: 2, seed: 2, variant: 1 },
    { key: 9, scale: 'natural_minor', bars: 2, seed: 3, variant: 2 },
  ];
  write(
    'bass.json',
    'Informational: generateBassline output (no chords) for explicit params. required=false.',
    bassCases.map((p) => ({
      name: `bass key ${p.key} ${p.scale} bars ${p.bars} seed ${p.seed} variant ${p.variant}`,
      required: false,
      input: p,
      expected: generateBassline(p),
    })),
  );

  // (e) Chord detection per bar (required: Python detect_chords_per_bar must match).
  const { detectChordsPerBar } = await server.ssrLoadModule('/src/theory/detect.ts');
  const BAR = 1920;
  const HALF = BAR / 2;
  const stack = (pitches, startTick, durationTick) =>
    pitches.map((pitch) => ({ pitch, startTick, durationTick }));
  const detectCases = [
    {
      name: 'detect C Am F G progression, one chord per bar',
      key: 0,
      scale: 'major',
      bars: 4,
      notes: [
        ...stack([60, 64, 67], 0, BAR),
        ...stack([57, 60, 64], BAR, BAR),
        ...stack([53, 57, 60], 2 * BAR, BAR),
        ...stack([55, 59, 62], 3 * BAR, BAR),
      ],
    },
    {
      name: 'detect non-diatonic Cm in C major',
      key: 0,
      scale: 'major',
      bars: 1,
      notes: stack([60, 63, 67], 0, BAR),
    },
    {
      name: 'detect empty bar between chords',
      key: 0,
      scale: 'major',
      bars: 3,
      notes: [...stack([60, 64, 67], 0, BAR), ...stack([55, 59, 62], 2 * BAR, BAR)],
    },
    {
      name: 'detect two chords in one bar',
      key: 0,
      scale: 'major',
      bars: 1,
      notes: [...stack([60, 64, 67], 0, HALF), ...stack([55, 59, 62], HALF, HALF)],
    },
    {
      name: 'detect bar with only two pitch classes gives no chord',
      key: 0,
      scale: 'major',
      bars: 1,
      notes: [...stack([60, 67], 0, BAR), ...stack([72], 0, BAR)],
    },
    {
      name: 'detect first-inversion C chord (E G C) in C major',
      key: 0,
      scale: 'major',
      bars: 1,
      notes: stack([52, 55, 60], 0, BAR),
    },
    {
      name: 'detect diminished chord and seventh chord in A natural minor',
      key: 9,
      scale: 'natural_minor',
      bars: 2,
      notes: [...stack([59, 62, 65], 0, BAR), ...stack([57, 60, 64, 67], BAR, BAR)],
    },
    {
      name: 'detect chord starting in the previous bar and sustaining',
      key: 7,
      scale: 'major',
      bars: 2,
      notes: stack([55, 59, 62], HALF, BAR),
    },
  ];
  write(
    'detect.json',
    'detectChordsPerBar: input {key, scale, bars, notes[{pitch,startTick,durationTick}]}, expected is chord names per bar (array of arrays).',
    detectCases.map(({ name, key, scale, bars, notes }) => ({
      name,
      input: { key, scale, bars, notes },
      expected: detectChordsPerBar(notes, bars, key, scale),
    })),
  );
} finally {
  await server.close();
}
