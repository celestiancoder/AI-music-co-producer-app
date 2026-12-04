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
const clock = vi.hoisted(() => {
  const listeners = new Set<(ticks: number, playing: boolean) => void>();
  return {
    listeners,
    subscribe: vi.fn((l: (ticks: number, playing: boolean) => void) => {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    }),
    emit: (ticks: number, playing: boolean) => listeners.forEach((l) => l(ticks, playing)),
  };
});
vi.mock('../../audio/audioRuntime', () => ({ getAudioRuntime: () => ({ engine, clock }) }));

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

  it('subscribes to the shared clock instead of running its own rAF loop, and unsubscribes on unmount (Req 16.2)', () => {
    uiStore.getState().selectTrack(track('bass').id);
    const { unmount } = render(<PianoRoll />);
    expect(clock.listeners.size).toBe(1);
    act(() => clock.emit(480, true));
    unmount();
    expect(clock.listeners.size).toBe(0);
  });

  it('scrolls to low notes when a reveal is requested, without changing the Project (Req 8.25)', () => {
    const bass = track('bass');
    addNote(bass.id, { pitch: 36, startTick: 0, durationTick: 480, velocity: 100 });
    uiStore.getState().selectTrack(bass.id);
    render(<PianoRoll />);
    // Pitch 36 is far below the first view, so it was scrolled into the 420px surface.
    const y = noteRows()[0]!;
    expect(y).toBeGreaterThanOrEqual(0);
    expect(y + 14).toBeLessThanOrEqual(420);

    const version = getState().meta.version;
    act(() => uiStore.getState().revealNotes(bass.id));
    expect(getState().meta.version).toBe(version);
    expect(noteRows()[0]).toBe(y);
  });

  it('does not import store actions; edits go through interactions', () => {
    expect(source).not.toMatch(/store\/actions/);
    expect(source).toMatch(/createInteractions/);
  });
});

describe('EditorPanel', () => {
  it('shows the drum grid for a drums Track and the piano roll for others', () => {
    uiStore.getState().selectTrack(track('drums').id);
    render(<EditorPanel />);
    expect(screen.getByTestId('drum-grid')).toBeTruthy();
    expect(screen.queryByTestId('pianoroll-surface')).toBeNull();

    act(() => uiStore.getState().selectTrack(track('bass').id));
    expect(screen.getByTestId('pianoroll-surface')).toBeTruthy();
    expect(screen.queryByTestId('drum-grid')).toBeNull();
  });
});
