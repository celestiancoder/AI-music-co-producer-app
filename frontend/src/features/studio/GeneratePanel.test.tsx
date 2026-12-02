import { fireEvent, render, screen } from '@testing-library/react';
import { act } from 'react';
import { addNote, deleteTrack, insertGenerated, newProject } from '../../store/actions';
import { getHistory } from '../../store/history';
import { getState } from '../../store/projectStore';
import { uiStore } from '../../store/uiStore';
import { GeneratePanel } from './GeneratePanel';

const chordsTrack = () => getState().doc.tracks.find((t) => t.type === 'chords')!;
const bassTrack = () => getState().doc.tracks.find((t) => t.type === 'bass')!;
const drumsTrack = () => getState().doc.tracks.find((t) => t.type === 'drums')!;
const note = (pitch: number, startTick = 0) => ({ pitch, startTick, durationTick: 480, velocity: 100 });
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

beforeEach(() => {
  act(() => {
    newProject();
    uiStore.getState().reset();
  });
});

describe('insertGenerated', () => {
  it('add keeps existing notes, replace removes them, both as one history entry (Req 6.5)', () => {
    const id = chordsTrack().id;
    addNote(id, note(60));
    const before = getHistory().length;
    expect(insertGenerated(id, [note(62), note(64, 480)], 'add').ok).toBe(true);
    expect(chordsTrack().notes).toHaveLength(3);
    expect(getHistory()).toHaveLength(before + 1);
    expect(new Set(chordsTrack().notes.map((n) => n.id)).size).toBe(3);

    expect(insertGenerated(id, [note(67)], 'replace').ok).toBe(true);
    expect(chordsTrack().notes.map((n) => n.pitch)).toEqual([67]);
    expect(getHistory()).toHaveLength(before + 2);
  });

  it('leaves the project unchanged when any note is invalid', () => {
    const id = chordsTrack().id;
    addNote(id, note(60));
    const doc = getState().doc;
    const version = getState().meta.version;
    const result = insertGenerated(id, [note(62), note(200)], 'replace');
    expect(result.ok).toBe(false);
    expect(getState().doc).toBe(doc);
    expect(getState().meta.version).toBe(version);
  });

  it('rejects drum tracks and unknown tracks', () => {
    const doc = getState().doc;
    expect(insertGenerated(drumsTrack().id, [note(60)], 'add').ok).toBe(false);
    expect(insertGenerated('nope', [note(60)], 'add').ok).toBe(false);
    expect(getState().doc).toBe(doc);
  });
});

describe('GeneratePanel', () => {
  it('inserts chords into an empty chords track, selects it and confirms (Req 6.2)', () => {
    render(<GeneratePanel initialSeed={1} />);
    click('Generate chords');
    expect(chordsTrack().notes.length).toBeGreaterThan(0);
    expect(uiStore.getState().selectedTrackId).toBe(chordsTrack().id);
    expect(screen.getByRole('status')).toHaveTextContent('Added chords');
  });

  it('generates a bassline from the chords track roots (Req 6.9)', () => {
    render(<GeneratePanel initialSeed={1} />);
    click('Generate chords');
    click('Generate bassline');
    expect(bassTrack().notes.length).toBeGreaterThan(0);
    expect(uiStore.getState().selectedTrackId).toBe(bassTrack().id);
  });

  it('asks Replace, Add or Cancel when the track has notes; Cancel and Esc leave it unchanged', () => {
    addNote(chordsTrack().id, note(30));
    render(<GeneratePanel initialSeed={1} />);
    click('Generate chords');
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    click('Cancel');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(chordsTrack().notes.map((n) => n.pitch)).toEqual([30]);

    click('Generate chords');
    fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(chordsTrack().notes).toHaveLength(1);
  });

  it('Replace swaps the notes and Add appends', () => {
    addNote(chordsTrack().id, note(30));
    render(<GeneratePanel initialSeed={1} />);
    click('Generate chords');
    click('Add');
    const afterAdd = chordsTrack().notes.length;
    expect(afterAdd).toBeGreaterThan(1);
    click('Generate chords');
    click('Replace');
    expect(chordsTrack().notes.some((n) => n.pitch === 30)).toBe(false);
    expect(chordsTrack().notes.length).toBe(afterAdd - 1);
  });

  it('Regenerate produces different notes', () => {
    render(<GeneratePanel initialSeed={1} />);
    expect(screen.getByRole('button', { name: 'Regenerate' })).toBeDisabled();
    click('Generate chords');
    const first = chordsTrack().notes.map((n) => [n.pitch, n.startTick]);
    click('Regenerate');
    click('Replace');
    const second = chordsTrack().notes.map((n) => [n.pitch, n.startTick]);
    expect(second).not.toEqual(first);
  });

  it('shows a plain error and changes nothing when the target track is missing (Req 6.12)', () => {
    // A zero-length loop cannot be set (minimum 1 bar), so test the missing-track failure path.
    act(() => {
      deleteTrack(bassTrack().id);
    });
    render(<GeneratePanel initialSeed={1} />);
    const after = getState().doc;
    click('Generate bassline');
    expect(screen.getByRole('alert')).toHaveTextContent('no bass track');
    expect(getState().doc).toBe(after);
  });
});
