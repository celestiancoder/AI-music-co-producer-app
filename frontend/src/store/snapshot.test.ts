import { describe, expect, it } from 'vitest';
import { buildSnapshot } from '../domain/snapshot';
import type { DrumLane, Note, ProjectDocument, Track, TrackType } from '../domain/types';
import { detectChordsPerBar } from '../theory/detect';
import { buildCompositionSnapshot } from './snapshot';

const BAR = 1920;
let nid = 0;
const note = (pitch: number, startTick: number, durationTick = 480, velocity = 100): Note => ({
  id: `n${nid++}`,
  pitch,
  startTick,
  durationTick,
  velocity,
});
const track = (type: TrackType, notes: Note[] = [], name = 'SECRET_TRACK'): Track => ({
  id: `t-${type}-${nid++}`,
  name,
  type,
  voicePreset: 'default',
  mixer: { volume: 0.8, mute: false, solo: false },
  notes,
});
const drums = (on: Partial<Record<DrumLane, number[]>>): Track => {
  const steps = {
    kick: Array<boolean>(16).fill(false),
    snare: Array<boolean>(16).fill(false),
    closed_hat: Array<boolean>(16).fill(false),
    open_hat: Array<boolean>(16).fill(false),
  };
  for (const lane of Object.keys(on) as DrumLane[]) for (const i of on[lane] ?? []) steps[lane][i] = true;
  return { ...track('drums'), drumPattern: { stepCount: 16, steps } };
};
const doc = (tracks: Track[], bars = 4): ProjectDocument => ({
  schemaVersion: 1,
  settings: { bpm: 120, key: 0, scale: 'major', loop: { bars, enabled: true } },
  tracks,
});
const chord = (bar: number, pitches: number[]): Note[] =>
  pitches.map((p) => note(p, bar * BAR, BAR));

describe('buildSnapshot (Req 7.1 to 7.6, 7.10)', () => {
  it('reports null stats and count 0 for an empty track', () => {
    const s = buildCompositionSnapshot(doc([track('bass')]));
    expect(s.tracks[0]).toEqual({
      type: 'bass',
      noteCount: 0,
      lowestPitch: null,
      highestPitch: null,
      avgVelocity: null,
      notesPerBar: 0,
    });
  });

  it('computes range, rounded average velocity and notes per bar to 2 decimals', () => {
    const t = track('melody', [note(60, 0, 480, 100), note(72, 480, 480, 101), note(65, 960, 480, 100)]);
    const s = buildCompositionSnapshot(doc([t]));
    expect(s.tracks[0]).toMatchObject({
      noteCount: 3,
      lowestPitch: 60,
      highestPitch: 72,
      avgVelocity: 100,
      notesPerBar: 0.75,
    });
    expect(buildCompositionSnapshot(doc([t], 3)).tracks[0]?.notesPerBar).toBe(1);
    expect(buildCompositionSnapshot(doc([track('melody', [note(60, 0), note(62, 0)])], 3)).tracks[0]?.notesPerBar).toBe(0.67);
  });

  it('detects a C major progression C, Am, F, G', () => {
    const notes = [
      ...chord(0, [60, 64, 67]),
      ...chord(1, [57, 60, 64]),
      ...chord(2, [53, 57, 60]),
      ...chord(3, [55, 59, 62]),
    ];
    expect(buildCompositionSnapshot(doc([track('chords', notes)])).chordsPerBar).toEqual([
      ['C'],
      ['Am'],
      ['F'],
      ['G'],
    ]);
  });

  it('gives [] for bars without a chord and detects non-diatonic triads', () => {
    const out = detectChordsPerBar([...chord(1, [60, 63, 67]), ...chord(2, [62, 65])], 4, 0, 'major');
    expect(out).toEqual([[], ['Cm'], [], []]);
  });

  it('lists two chords in one bar in time order', () => {
    const half = BAR / 2;
    const notes = [60, 64, 67].map((p) => note(p, 0, half)).concat([62, 67, 71].map((p) => note(p, half, half)));
    expect(detectChordsPerBar(notes, 1, 0, 'major')).toEqual([['C', 'G']]);
  });

  it('expands the 16-step pattern across a 4-bar loop', () => {
    const s = buildCompositionSnapshot(doc([drums({ kick: [0, 8], snare: [4] })], 4));
    expect(s.drumSteps.kick).toEqual([0, 8, 16, 24, 32, 40, 48, 56]);
    expect(s.drumSteps.snare).toEqual([4, 20, 36, 52]);
    expect(s.drumSteps.closed_hat).toEqual([]);
    expect(s.drumSteps.open_hat).toEqual([]);
  });

  it('lists missing layers', () => {
    expect(buildCompositionSnapshot(doc([drums({}), track('bass'), track('lead', [note(60, 0)])])).missingLayers).toEqual([
      'drums',
      'bass',
      'chords',
      'melody',
    ]);
    const full = doc([drums({ kick: [0] }), track('bass', [note(36, 0)]), track('chords', chord(0, [60, 64, 67]))]);
    expect(buildCompositionSnapshot(full).missingLayers).toEqual(['melody']);
  });

  it('copies no names or free text into the JSON', () => {
    const d = doc([track('bass', [note(36, 0)], 'MySecretName'), drums({ kick: [0] })]);
    const json = JSON.stringify(buildCompositionSnapshot(d));
    expect(json).not.toContain('MySecretName');
    expect(json).not.toContain('SECRET_TRACK');
    expect(Object.keys(JSON.parse(json))).toEqual([
      'snapshotVersion', 'bpm', 'key', 'scale', 'loopBars', 'tracks', 'chordsPerBar', 'drumSteps', 'missingLayers',
    ]);
  });

  it('accepts an injected detector', () => {
    const s = buildSnapshot(doc([track('chords')], 2), () => [['X'], []]);
    expect(s.chordsPerBar).toEqual([['X'], []]);
  });

  it('builds in under 200 ms for 8 tracks and 4 bars', () => {
    const tracks: Track[] = [drums({ kick: [0, 4, 8, 12], closed_hat: [2, 6, 10, 14] })];
    for (let k = 0; k < 7; k++) {
      const notes: Note[] = [];
      for (let b = 0; b < 4; b++) for (let i = 0; i < 16; i++) notes.push(note(48 + ((i * 3 + k) % 24), b * BAR + i * 120, 120));
      tracks.push(track(k % 2 === 0 ? 'chords' : 'melody', notes));
    }
    const t0 = performance.now();
    buildCompositionSnapshot(doc(tracks, 4));
    expect(performance.now() - t0).toBeLessThan(200);
  });
});
