import { beforeEach, describe, expect, it } from 'vitest';
import {
  addNote,
  addTrack,
  deleteNotes,
  deleteTrack,
  loadProject,
  markSaved,
  moveNotes,
  newProject,
  renameProject,
  renameTrack,
  resizeNote,
  setBpm,
  setKey,
  setLoopBars,
  setMute,
  setScale,
  setSolo,
  setVelocity,
  setVolume,
  toggleStep,
} from './actions';
import { getHistory } from './history';
import { DEFAULT_PROJECT_NAME, getState, isDirty } from './projectStore';
import { applyCandidate } from './actions';
import type { PitchClass, ScaleId, Suggestion } from '../domain/types';

const trackOf = (type: string) => getState().doc.tracks.find((t) => t.type === type)!;
const note = { pitch: 60, startTick: 0, durationTick: 480, velocity: 100 };

beforeEach(() => {
  newProject();
});

describe('new project defaults (Req 1.1, 1.2, 1.7, 4.1)', () => {
  it('has BPM 120, key C, major and four empty tracks', () => {
    const { doc, meta } = getState();
    expect(doc.settings).toMatchObject({ bpm: 120, key: 0, scale: 'major' });
    expect(doc.tracks.map((t) => t.type)).toEqual(['drums', 'bass', 'chords', 'melody']);
    expect(doc.tracks.every((t) => t.notes.length === 0)).toBe(true);
    const pattern = trackOf('drums').drumPattern!;
    expect(pattern.stepCount).toBe(16);
    expect(Object.values(pattern.steps).every((row) => row.length === 16 && !row.some(Boolean))).toBe(true);
    expect(meta.version).toBe(0);
  });

  it('resets an edited project to the defaults, the default name and a clean state (Req 1.7)', () => {
    setBpm(90);
    setKey(5);
    setScale('natural_minor');
    addNote(trackOf('bass').id, note);
    toggleStep(trackOf('drums').id, 'snare', 4);
    addTrack('lead');
    renameProject('Old song');

    expect(newProject()).toEqual({ ok: true });
    const { doc, meta } = getState();
    expect(meta).toMatchObject({
      name: DEFAULT_PROJECT_NAME,
      projectId: null,
      version: 0,
      savedVersion: 0,
      saveStatus: 'saved',
    });
    expect(isDirty()).toBe(false);
    expect(doc.settings).toMatchObject({ bpm: 120, key: 0, scale: 'major' });
    expect(doc.tracks.map((t) => t.type)).toEqual(['drums', 'bass', 'chords', 'melody']);
    expect(doc.tracks.every((t) => t.notes.length === 0)).toBe(true);
    expect(Object.values(trackOf('drums').drumPattern!.steps).flat().some(Boolean)).toBe(false);
    expect(getHistory()).toHaveLength(0);
  });

  it('creates a project with a given name of 1 to 100 characters (Req 1.7)', () => {
    expect(newProject('A').ok).toBe(true);
    expect(getState().meta.name).toBe('A');
    const longest = 'x'.repeat(100);
    expect(newProject(longest).ok).toBe(true);
    expect(getState().meta.name).toBe(longest);
  });

  it('rejects an empty or 101-character new project name and keeps the current project (Req 1.7)', () => {
    setBpm(90);
    const before = getState();
    for (const bad of ['', 'x'.repeat(101)]) {
      expect(newProject(bad)).toMatchObject({ ok: false, error: { field: 'name' } });
    }
    expect(getState()).toBe(before);
  });

  it('keeps the project name editable within 1 to 100 characters (Req 1.7)', () => {
    expect(renameProject('x'.repeat(100)).ok).toBe(true);
    expect(renameProject('My song').ok).toBe(true);
    expect(getState().meta.name).toBe('My song');
    const before = getState();
    expect(renameProject('').ok).toBe(false);
    expect(renameProject('x'.repeat(101)).ok).toBe(false);
    expect(getState()).toBe(before);
  });
});

describe('key and scale changes (Req 1.6)', () => {
  it('leave pitch, start and duration of every note unchanged for all 12 keys and both scales', () => {
    addNote(trackOf('bass').id, { pitch: 36, startTick: 0, durationTick: 960, velocity: 90 });
    // C# and F# are outside C major, so a "snap to scale" bug would move them.
    addNote(trackOf('chords').id, { pitch: 61, startTick: 1920, durationTick: 1920, velocity: 80 });
    addNote(trackOf('melody').id, { pitch: 66, startTick: 240, durationTick: 120, velocity: 100 });
    toggleStep(trackOf('drums').id, 'kick', 0);
    const tracksBefore = getState().doc.tracks;

    const scales: ScaleId[] = ['major', 'natural_minor'];
    for (const scale of scales) {
      for (let key = 0; key < 12; key++) {
        expect(setKey(key as PitchClass).ok).toBe(true);
        expect(setScale(scale).ok).toBe(true);
        expect(getState().doc.settings).toMatchObject({ key, scale });
        expect(getState().doc.tracks).toEqual(tracksBefore);
      }
    }
  });
});

describe('act wrapper (Req 14.4, 14.6)', () => {
  it('applies a valid change, bumps version and records history', () => {
    const before = getHistory().length;
    expect(setBpm(140)).toEqual({ ok: true });
    expect(getState().doc.settings.bpm).toBe(140);
    expect(getState().meta.version).toBe(1);
    expect(getHistory().length).toBe(before + 1);
  });

  it('rejects an invalid BPM and leaves the state object untouched', () => {
    const before = getState();
    for (const bad of [39, 241, 120.5, NaN]) {
      const r = setBpm(bad);
      expect(r.ok).toBe(false);
    }
    expect(getState()).toBe(before);
  });

  it('rejects out-of-range key, scale and loop bars', () => {
    const before = getState();
    expect(setKey(12 as never).ok).toBe(false);
    expect(setScale('dorian' as never).ok).toBe(false);
    expect(setLoopBars(0).ok).toBe(false);
    expect(setLoopBars(9).ok).toBe(false);
    expect(getState()).toBe(before);
    expect(setLoopBars(8).ok).toBe(true);
    expect(setKey(7).ok && setScale('natural_minor').ok).toBe(true);
  });

  it('returns not_found for an unknown track', () => {
    const r = renameTrack('nope', 'X');
    expect(r).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });
});

describe('immutability (Req 14.5)', () => {
  it('throws on direct mutation of the document', () => {
    expect(() => {
      (getState().doc.settings as { bpm: number }).bpm = 200;
    }).toThrow();
    expect(() => {
      getState().doc.tracks.push(trackOf('bass'));
    }).toThrow();
    expect(getState().doc.settings.bpm).toBe(120);
  });
});

describe('tracks (Req 4.1, 4.2, 4.5, 4.8)', () => {
  it('adds tracks up to 16 with unique ids and then rejects', () => {
    for (let i = 4; i < 16; i++) expect(addTrack('lead').ok).toBe(true);
    const ids = getState().doc.tracks.map((t) => t.id);
    expect(ids.length).toBe(16);
    expect(new Set(ids).size).toBe(16);
    const before = getState();
    expect(addTrack('bass')).toMatchObject({ ok: false, error: { code: 'track_limit' } });
    expect(getState()).toBe(before);
  });

  it('renames with 1 to 50 characters only', () => {
    const id = trackOf('bass').id;
    expect(renameTrack(id, '').ok).toBe(false);
    expect(renameTrack(id, 'x'.repeat(51)).ok).toBe(false);
    expect(renameTrack(id, 'Sub').ok).toBe(true);
    expect(trackOf('bass').name).toBe('Sub');
  });

  it('deletes a track but never the last one', () => {
    const ids = getState().doc.tracks.map((t) => t.id);
    for (const id of ids.slice(1)) expect(deleteTrack(id).ok).toBe(true);
    expect(deleteTrack(ids[0]!).ok).toBe(false);
    expect(getState().doc.tracks.length).toBe(1);
  });

  it('deleting a track removes its notes and leaves the other tracks unchanged (Req 4.8)', () => {
    const melodyId = trackOf('melody').id;
    addNote(melodyId, note);
    addNote(melodyId, { ...note, pitch: 64 });
    addNote(trackOf('bass').id, { ...note, pitch: 36 });
    const others = getState().doc.tracks.filter((t) => t.id !== melodyId);

    expect(deleteTrack(melodyId)).toEqual({ ok: true });
    expect(getState().doc.tracks).toEqual(others);
    expect(getState().doc.tracks.flatMap((t) => t.notes).map((n) => n.pitch)).toEqual([36]);
  });
});

describe('mixer', () => {
  it('sets volume, mute and solo; rejects volume outside 0..1', () => {
    const id = trackOf('chords').id;
    expect(setVolume(id, 0.5).ok).toBe(true);
    expect(setVolume(id, 1.1).ok).toBe(false);
    expect(setVolume(id, -0.1).ok).toBe(false);
    expect(setMute(id, true).ok && setSolo(id, true).ok).toBe(true);
    expect(trackOf('chords').mixer).toEqual({ volume: 0.5, mute: true, solo: true });
  });
});

describe('notes', () => {
  it('adds notes with unique ids', () => {
    const id = trackOf('melody').id;
    addNote(id, note);
    addNote(id, note);
    const ids = trackOf('melody').notes.map((n) => n.id);
    expect(ids.length).toBe(2);
    expect(new Set(ids).size).toBe(2);
  });

  it('rejects invalid notes and notes on a drum track', () => {
    const id = trackOf('melody').id;
    expect(addNote(id, { ...note, pitch: 128 }).ok).toBe(false);
    expect(addNote(id, { ...note, startTick: -1 }).ok).toBe(false);
    expect(addNote(id, { ...note, durationTick: 0 }).ok).toBe(false);
    expect(addNote(id, { ...note, velocity: 0 }).ok).toBe(false);
    expect(addNote(trackOf('drums').id, note).ok).toBe(false);
    expect(trackOf('melody').notes.length).toBe(0);
  });

  it('moves, resizes, sets velocity and deletes', () => {
    const id = trackOf('melody').id;
    addNote(id, note);
    addNote(id, { ...note, pitch: 64, startTick: 480 });
    const [a, b] = trackOf('melody').notes.map((n) => n.id) as [string, string];

    expect(moveNotes(id, [a, b], 120, 2).ok).toBe(true);
    expect(trackOf('melody').notes.map((n) => [n.startTick, n.pitch])).toEqual([
      [120, 62],
      [600, 66],
    ]);
    // moving before tick 0 rejects the whole move
    const before = getState();
    expect(moveNotes(id, [a, b], -500, 0).ok).toBe(false);
    expect(getState()).toBe(before);

    expect(resizeNote(id, a, 240).ok).toBe(true);
    expect(resizeNote(id, a, 0).ok).toBe(false);
    expect(setVelocity(id, [a, b], 80).ok).toBe(true);
    expect(setVelocity(id, [a], 128).ok).toBe(false);
    expect(trackOf('melody').notes.map((n) => n.velocity)).toEqual([80, 80]);

    expect(deleteNotes(id, [a]).ok).toBe(true);
    expect(trackOf('melody').notes.map((n) => n.id)).toEqual([b]);
    expect(deleteNotes(id, ['missing']).ok).toBe(false);
  });
});

describe('toggleStep', () => {
  it('toggles a step on and off and rejects bad input', () => {
    const id = trackOf('drums').id;
    toggleStep(id, 'kick', 4);
    expect(trackOf('drums').drumPattern!.steps.kick[4]).toBe(true);
    toggleStep(id, 'kick', 4);
    expect(trackOf('drums').drumPattern!.steps.kick[4]).toBe(false);
    expect(toggleStep(id, 'kick', 16).ok).toBe(false);
    expect(toggleStep(id, 'kick', -1).ok).toBe(false);
    expect(toggleStep(trackOf('bass').id, 'kick', 0).ok).toBe(false);
  });
});

describe('dirty tracking and loading', () => {
  it('is dirty after an action and clean after markSaved of the current version', () => {
    expect(isDirty()).toBe(false);
    setBpm(100);
    expect(isDirty()).toBe(true);
    const sent = getState().meta.version;
    setBpm(101);
    markSaved(sent, 2);
    expect(isDirty()).toBe(true); // edited again while saving
    markSaved(getState().meta.version, 3);
    expect(isDirty()).toBe(false);
  });

  it('loadProject replaces the document, and rejects an invalid one', () => {
    const doc = structuredClone(getState().doc);
    doc.settings.bpm = 90;
    const stored = { id: 'p1', name: 'Song', revision: 4, createdAt: '', updatedAt: '', document: doc };
    expect(loadProject(stored).ok).toBe(true);
    expect(getState().doc.settings.bpm).toBe(90);
    expect(getState().meta).toMatchObject({ projectId: 'p1', revision: 4, version: 0, savedVersion: 0 });

    const bad = structuredClone(doc);
    bad.settings.bpm = 1000;
    const before = getState();
    expect(loadProject({ ...stored, document: bad }).ok).toBe(false);
    expect(getState()).toBe(before);
  });
});

describe('applyCandidate (Req 9.7, 8.5, 9.10)', () => {
  const sugg = (over: Partial<Suggestion>): Suggestion => ({
    id: 's',
    layer: 'bass',
    title: 'Steady root bass',
    plainDescription: 'A low note on each beat.',
    rationale: 'r',
    citedDecisionIds: [],
    provider: 'rule_based',
    pattern: {
      kind: 'notes',
      notes: [
        { pitch: 36, startTick: 0, durationTick: 480, velocity: 90 },
        { pitch: 43, startTick: 480, durationTick: 480, velocity: 90 },
      ],
    },
    ...over,
  });

  it('inserts notes into the first bass track as one history entry', () => {
    const before = getHistory().length;
    const res = applyCandidate(sugg({}));
    expect(res).toEqual({ ok: true, trackId: trackOf('bass').id });
    expect(trackOf('bass').notes).toHaveLength(2);
    expect(trackOf('bass').notes.every((n) => n.id.length > 0)).toBe(true);
    expect(getHistory().length).toBe(before + 1);
  });

  it('turns on drum steps', () => {
    const res = applyCandidate(
      sugg({
        layer: 'drums',
        pattern: { kind: 'drums', stepCount: 16, steps: { kick: [0, 8], snare: [4], closed_hat: [], open_hat: [] } },
      }),
    );
    expect(res.ok).toBe(true);
    const steps = trackOf('drums').drumPattern!.steps;
    expect(steps.kick[0] && steps.kick[8] && steps.snare[4]).toBe(true);
    expect(steps.kick[1]).toBe(false);
  });

  it('rejects a failing suggestion and leaves the project unchanged', () => {
    const before = getState().doc;
    const v = getState().meta.version;
    const res = applyCandidate(sugg({ title: 'Some midi notes' }));
    expect(res.ok).toBe(false);
    expect(getState().doc).toBe(before);
    expect(getState().meta.version).toBe(v);
  });

  it('rejects when there is no target track', () => {
    deleteTrack(trackOf('melody').id);
    const before = getState().doc;
    const res = applyCandidate(sugg({ layer: 'melody' }));
    expect(res.ok).toBe(false);
    expect(getState().doc).toBe(before);
  });
});
