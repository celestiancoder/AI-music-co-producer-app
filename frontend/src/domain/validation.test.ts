import { describe, expect, it } from 'vitest';
import type { DrumPattern, ProjectDocument, Track } from './types';
import {
  validateBpm,
  validateDocument,
  validateDrumPattern,
  validateNote,
  validateProjectName,
  validateRefinementText,
  validateTrackName,
  validateVelocity,
} from './validation';

const track = (id: string, noteIds: string[] = []): Track => ({
  id,
  name: `Track ${id}`,
  type: 'bass',
  voicePreset: 'bass',
  mixer: { volume: 0.8, mute: false, solo: false },
  notes: noteIds.map((n) => ({ id: n, pitch: 40, startTick: 0, durationTick: 120, velocity: 90 })),
});

const doc = (tracks: Track[]): ProjectDocument => ({
  schemaVersion: 1,
  settings: { bpm: 120, key: 0, scale: 'major', loop: { bars: 4, enabled: true } },
  tracks,
});

describe('scalar validators', () => {
  it('accepts BPM 40..240 integers only', () => {
    expect(validateBpm(40)).toBeNull();
    expect(validateBpm(240)).toBeNull();
    expect(validateBpm(39)?.field).toBe('bpm');
    expect(validateBpm(241)).not.toBeNull();
    expect(validateBpm(120.5)).not.toBeNull();
  });

  it('checks name and text lengths', () => {
    expect(validateProjectName('')).not.toBeNull();
    expect(validateProjectName('a'.repeat(100))).toBeNull();
    expect(validateProjectName('a'.repeat(101))).not.toBeNull();
    expect(validateTrackName('a'.repeat(50))).toBeNull();
    expect(validateTrackName('a'.repeat(51))?.field).toBe('name');
    expect(validateRefinementText('a'.repeat(200))).toBeNull();
    expect(validateRefinementText('a'.repeat(201))).not.toBeNull();
    expect(validateRefinementText('')).not.toBeNull();
  });

  it('checks velocity 1..127', () => {
    expect(validateVelocity(1)).toBeNull();
    expect(validateVelocity(127)).toBeNull();
    expect(validateVelocity(0)).not.toBeNull();
    expect(validateVelocity(128)).not.toBeNull();
  });
});

describe('validateNote', () => {
  const ok = { pitch: 60, startTick: 0, durationTick: 1, velocity: 100 };
  it('accepts a valid note', () => expect(validateNote(ok)).toBeNull());
  it('names the invalid field', () => {
    expect(validateNote({ ...ok, pitch: 128 })?.field).toBe('note.pitch');
    expect(validateNote({ ...ok, startTick: -1 })?.field).toBe('note.startTick');
    expect(validateNote({ ...ok, durationTick: 0 })?.field).toBe('note.durationTick');
    expect(validateNote({ ...ok, velocity: 0 })?.field).toBe('note.velocity');
    expect(validateNote({ ...ok, startTick: 1.5 })?.field).toBe('note.startTick');
  });
});

describe('validateDrumPattern', () => {
  const row = (n: number) => Array<boolean>(n).fill(false);
  const pattern = (n: 16 | 32): DrumPattern => ({
    stepCount: n,
    steps: { kick: row(n), snare: row(n), closed_hat: row(n), open_hat: row(n) },
  });
  it('accepts matching lengths', () => expect(validateDrumPattern(pattern(32))).toBeNull());
  it('rejects a lane of the wrong length', () => {
    const p = pattern(16);
    p.steps.snare = row(15);
    expect(validateDrumPattern(p)?.field).toBe('drumPattern.steps.snare');
  });
});

describe('validateDocument', () => {
  it('accepts a valid document', () => {
    expect(validateDocument(doc([track('a', ['n1']), track('b', ['n2'])]))).toBeNull();
  });
  it('enforces 1..16 tracks', () => {
    expect(validateDocument(doc([]))?.field).toBe('tracks');
    const many = Array.from({ length: 17 }, (_, i) => track(`t${i}`));
    expect(validateDocument(doc(many))?.code).toBe('invalid_track_count');
    expect(validateDocument(doc(many.slice(0, 16)))).toBeNull();
  });
  it('rejects duplicate track ids and note ids', () => {
    expect(validateDocument(doc([track('a'), track('a')]))?.field).toBe('tracks[1].id');
    expect(validateDocument(doc([track('a', ['n']), track('b', ['n'])]))?.field).toBe(
      'tracks[1].notes[0].id',
    );
  });
  it('reports bad note fields with the full path', () => {
    const t = track('a', ['n']);
    t.notes[0]!.velocity = 200;
    expect(validateDocument(doc([t]))?.field).toBe('tracks[0].notes[0].velocity');
  });
  it('reports a bad bpm', () => {
    const d = doc([track('a')]);
    d.settings.bpm = 10;
    expect(validateDocument(d)?.field).toBe('settings.bpm');
  });
});
