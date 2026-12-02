// Task 12.4: piano roll component and editor switch (Req 3.1, 4.4, 16.4, 16.6).
// jsdom has no canvas, so getContext is stubbed with a recording fake context per layer.
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const engine = vi.hoisted(() => ({
  previewNote: vi.fn(),
  releasePreview: vi.fn(),
  isPlaying: vi.fn(() => false),
  getPositionTicks: vi.fn(() => 0),
}));
vi.mock('../../audio/audioRuntime', () => ({ getAudioRuntime: () => ({ engine }) }));

import { EditorPanel } from '../../app/EditorPanel';
import { addNote, newProject } from '../../store/actions';
import { getState } from '../../store/projectStore';
import { uiStore } from '../../store/uiStore';
import source from './PianoRoll.tsx?raw';
import { PianoRoll } from './PianoRoll';
import { pitchToY } from './render';

interface Recorder {
  fills: Array<[number, number, number, number]>;
}
const recorders = new Map<string, Recorder>();

function makeContext(layer: string) {
  const rec: Recorder = { fills: [] };
  recorders.set(layer, rec);
  return {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    fillRect: (x: number, y: number, w: number, h: number) => rec.fills.push([x, y, w, h]),
    strokeRect: () => undefined,
    clearRect: () => {
      rec.fills = [];
    },
    setTransform: () => undefined,
  };
}

const track = (type: string) => getState().doc.tracks.find((t) => t.type === type)!;
const noteRows = () => recorders.get('notes')!.fills.map((f) => f[1]);
// Default viewport used by the component: scrollRow 43, rowHeight 14.
const rowY = (pitch: number) =>
  pitchToY(pitch, { scrollRow: 43, rowHeight: 14 } as Parameters<typeof pitchToY>[1]);

beforeEach(() => {
  recorders.clear();
  Object.values(engine).forEach((f) => f.mockClear());
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    return makeContext(this.dataset.layer ?? 'unknown') as unknown as CanvasRenderingContext2D;
  } as never);
  newProject();
  uiStore.getState().reset();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('PianoRoll', () => {
  it('draws only the selected Track notes and swaps them when the Track changes (Req 4.4)', () => {
    const bass = track('bass');
    const chords = track('chords');
    addNote(bass.id, { pitch: 60, startTick: 0, durationTick: 480, velocity: 100 });
    addNote(chords.id, { pitch: 72, startTick: 0, durationTick: 480, velocity: 100 });
    uiStore.getState().selectTrack(bass.id);
    render(<PianoRoll />);
    expect(noteRows()).toEqual([rowY(60)]);

    act(() => uiStore.getState().selectTrack(chords.id));
    expect(noteRows()).toEqual([rowY(72)]);
  });

  it('shows the velocity rejection message and keeps the previous value (Req 3.7)', () => {
    const bass = track('bass');
    addNote(bass.id, { pitch: 60, startTick: 0, durationTick: 480, velocity: 90 });
    const id = track('bass').notes[0]!.id;
    uiStore.getState().selectTrack(bass.id);
    uiStore.getState().setSelectedNoteIds([id]);
    render(<PianoRoll />);

    const input = screen.getByLabelText('Velocity') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '200' } });
    fireEvent.blur(input);
    expect(screen.getByRole('alert').textContent).toBe('Velocity must be a whole number from 1 to 127.');
    expect(input.value).toBe('90');
    expect(track('bass').notes[0]!.velocity).toBe(90);

    fireEvent.change(input, { target: { value: '64' } });
    fireEvent.blur(input);
    expect(track('bass').notes[0]!.velocity).toBe(64);
  });

  it('cancels the requestAnimationFrame loop on unmount (Req 16.2)', () => {
    engine.isPlaying.mockReturnValue(true);
    const raf = vi.fn(() => 42);
    const caf = vi.fn();
    vi.stubGlobal('requestAnimationFrame', raf);
    vi.stubGlobal('cancelAnimationFrame', caf);
    uiStore.getState().selectTrack(track('bass').id);
    const { unmount } = render(<PianoRoll />);
    expect(raf).toHaveBeenCalled();
    unmount();
    expect(caf).toHaveBeenCalledWith(42);
  });

  it('does not import store actions; edits go through interactions', () => {
    expect(source).not.toMatch(/store\/actions/);
    expect(source).toMatch(/createInteractions/);
  });
});

describe('EditorPanel', () => {
  it('shows the drum placeholder for a drums Track and the piano roll for others', () => {
    uiStore.getState().selectTrack(track('drums').id);
    render(<EditorPanel />);
    expect(screen.getByText('Drum grid (task 10.3)')).toBeTruthy();
    expect(screen.queryByTestId('pianoroll-surface')).toBeNull();

    act(() => uiStore.getState().selectTrack(track('bass').id));
    expect(screen.getByTestId('pianoroll-surface')).toBeTruthy();
    expect(screen.queryByText('Drum grid (task 10.3)')).toBeNull();
  });
});
