// Task 12.5: pointer gestures on the real PianoRoll, drawn into a recording fake 2D context
// (jsdom has no canvas). Checks the ghost drawn on the overlay while dragging, that the store
// changes only on release with one named action, and that the notes layer repaints the result
// (Req 3.2, 3.3, 3.5). Colours are compared only through the theme constants.
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../audio/audioRuntime', () => ({
  getAudioRuntime: () => ({
    engine: { previewNote: () => undefined, releasePreview: () => undefined },
    clock: { subscribe: () => () => undefined },
  }),
}));

import type { Note } from '../../domain/types';
import { addNote, newProject } from '../../store/actions';
import { getHistory } from '../../store/history';
import { getState } from '../../store/projectStore';
import { uiStore } from '../../store/uiStore';
import { CANVAS_COLOURS, TRACK_COLOURS } from '../../ui/theme';
import { PianoRoll } from './PianoRoll';
import { pitchToY, tickToX, type Viewport } from './render';

type Rect = [number, number, number, number];
interface Op {
  op: 'fill' | 'stroke';
  rect: Rect;
  style: string;
}

/** Latest frame per canvas layer: the operations since that layer's last clearRect. */
const frames = new Map<string, Op[]>();

function makeContext(layer: string) {
  const record = (op: Op['op'], rect: Rect, style: unknown) => frames.get(layer)!.push({ op, rect, style: String(style) });
  frames.set(layer, frames.get(layer) ?? []);
  const ctx = {
    fillStyle: '' as unknown,
    strokeStyle: '' as unknown,
    lineWidth: 1,
    fillRect: (x: number, y: number, w: number, h: number) => record('fill', [x, y, w, h], ctx.fillStyle),
    strokeRect: (x: number, y: number, w: number, h: number) => record('stroke', [x, y, w, h], ctx.strokeStyle),
    clearRect: () => frames.set(layer, []),
    setTransform: () => undefined,
  };
  return ctx;
}

// The component's starting viewport (PianoRoll.tsx): 800 x 420 px, 0.1 px per tick, 14 px rows, scrollRow 43.
const VP: Viewport = {
  width: 800,
  height: 420,
  scrollTick: 0,
  scrollRow: 43,
  pxPerTick: 0.1,
  rowHeight: 14,
  key: 0,
  scale: 'major',
};
const yOf = (pitch: number) => pitchToY(pitch, VP) + VP.rowHeight / 2;
/** Where a note (or ghost) with these values is drawn. */
const rectOf = (n: Pick<Note, 'startTick' | 'pitch' | 'durationTick'>): Rect => [
  tickToX(n.startTick, VP),
  pitchToY(n.pitch, VP),
  n.durationTick * VP.pxPerTick,
  VP.rowHeight,
];

const expectRect = (actual: Rect | undefined, expected: Rect) => {
  expect(actual).toBeDefined();
  actual!.forEach((v, i) => expect(v).toBeCloseTo(expected[i]!, 6));
};

const fills = (layer: string, style?: string) =>
  frames.get(layer)!.filter((o) => o.op === 'fill' && (style === undefined || o.style === style));
const strokes = (layer: string, style: string) =>
  frames.get(layer)!.filter((o) => o.op === 'stroke' && o.style === style);
const ghosts = () => fills('overlay', CANVAS_COLOURS.dragFill);

let trackId: string;
const notes = () => getState().doc.tracks.find((t) => t.id === trackId)!.notes;
const actionNames = (from: number) =>
  getHistory()
    .slice(from)
    .map((e) => e.name);

const overlay = () => screen.getByTestId('pianoroll-surface').querySelector('canvas[data-layer="overlay"]')!;
const down = (x: number, y: number) => fireEvent.pointerDown(overlay(), { clientX: x, clientY: y, pointerId: 1 });
const move = (x: number, y: number) => fireEvent.pointerMove(overlay(), { clientX: x, clientY: y, pointerId: 1 });
const up = (x: number, y: number) => fireEvent.pointerUp(overlay(), { clientX: x, clientY: y, pointerId: 1 });

beforeEach(() => {
  frames.clear();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    return makeContext(this.dataset.layer ?? 'unknown') as unknown as CanvasRenderingContext2D;
  } as never);
  newProject();
  uiStore.getState().reset();
  trackId = getState().doc.tracks.find((t) => t.type === 'bass')!.id;
  uiStore.getState().selectTrack(trackId);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('PianoRoll gestures', () => {
  it('a click on an empty cell adds one note and paints it in the layer colour (Req 3.2)', () => {
    render(<PianoRoll />);
    const before = getHistory().length;
    down(25, yOf(64)); // tick 250
    up(25, yOf(64));
    expect(actionNames(before)).toEqual(['addNote']);
    const drawn = { pitch: 64, startTick: 240, durationTick: 120, velocity: 100 };
    expect(notes()).toEqual([expect.objectContaining(drawn)]);
    expect(fills('notes')).toHaveLength(1);
    expectRect(fills('notes')[0]!.rect, rectOf(drawn));
    expect(fills('notes')[0]!.style).toBe(TRACK_COLOURS.bass);
    expect(ghosts()).toEqual([]);
  });

  it('dragging a note draws a snapped ghost and leaves the store alone until release (Req 3.3)', () => {
    addNote(trackId, { pitch: 60, startTick: 480, durationTick: 480, velocity: 100 }); // x 48..96
    render(<PianoRoll />);
    const doc = getState().doc;
    const before = getHistory().length;

    down(60, yOf(60));
    move(75, yOf(60) - 14);
    move(93, yOf(60) - 28); // 330 ticks right (810 -> 840 on the 1/16 grid), two rows up
    const target = { startTick: 840, pitch: 62, durationTick: 480 };
    expect(ghosts()).toHaveLength(1);
    expectRect(ghosts()[0]!.rect, rectOf(target));
    expect(strokes('overlay', CANVAS_COLOURS.dragStroke)).toHaveLength(1);
    expect(getState().doc).toBe(doc);
    expect(getHistory()).toHaveLength(before);
    // The real note is still drawn at its old place, now selected.
    expectRect(fills('notes')[0]!.rect, rectOf({ startTick: 480, pitch: 60, durationTick: 480 }));
    expect(fills('notes')[0]!.style).toBe(CANVAS_COLOURS.noteSelected);

    up(93, yOf(60) - 28);
    expect(actionNames(before)).toEqual(['moveNotes']);
    expect(notes()[0]).toMatchObject(target);
    expect(ghosts()).toEqual([]);
    expect(fills('notes')).toHaveLength(1);
    expectRect(fills('notes')[0]!.rect, rectOf(target));
  });

  it('dragging the right edge on the 1/4 grid draws a resize ghost and commits one resizeNote (Req 3.5)', () => {
    addNote(trackId, { pitch: 60, startTick: 0, durationTick: 480, velocity: 100 }); // x 0..48, handle 42..48
    render(<PianoRoll />);
    fireEvent.click(screen.getByRole('button', { name: '1/4' }));
    expect(uiStore.getState().gridDivision).toBe('1/4');
    const before = getHistory().length;

    down(45, yOf(60));
    move(78, yOf(60)); // 330 ticks longer: 810 -> 960 on the 1/4 grid
    const target = { startTick: 0, pitch: 60, durationTick: 960 };
    expect(ghosts()).toHaveLength(1);
    expectRect(ghosts()[0]!.rect, rectOf(target));
    expect(getHistory()).toHaveLength(before);

    up(78, yOf(60));
    expect(actionNames(before)).toEqual(['resizeNote']);
    expect(notes()[0]).toMatchObject(target);
    expect(ghosts()).toEqual([]);
    expectRect(fills('notes')[0]!.rect, rectOf(target));
  });

  it('pointer cancel drops the ghost and changes nothing', () => {
    addNote(trackId, { pitch: 60, startTick: 480, durationTick: 480, velocity: 100 });
    render(<PianoRoll />);
    const doc = getState().doc;
    down(60, yOf(60));
    move(93, yOf(60));
    expect(ghosts()).toHaveLength(1);
    fireEvent.pointerCancel(overlay(), { pointerId: 1 });
    expect(ghosts()).toEqual([]);
    expect(getState().doc).toBe(doc);
  });
});
