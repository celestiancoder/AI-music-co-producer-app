// Task 12.5: gesture-to-action mapping at every grid division (Req 3.2, 3.3, 3.5).
// Synthetic pointer positions go through createInteractions against the real Project_Store.
// A gesture must commit exactly one named store action, or none. The action names come from the
// store's history log, which records one entry per accepted action.
import { beforeEach, describe, expect, it } from 'vitest';
import { gridTicks } from '../../domain/snap';
import type { GridDivision, Note } from '../../domain/types';
import { addNote, newProject } from '../../store/actions';
import { getHistory } from '../../store/history';
import { getState } from '../../store/projectStore';
import { uiStore } from '../../store/uiStore';
import { DEFAULT_VELOCITY, DRAG_THRESHOLD_PX, createInteractions, type Interactions } from './interactions';
import { pitchToY, tickToX, type Viewport } from './render';

// The piano roll's own scale (0.1 px per tick, 14 px rows), scrolled one bar right and 43 rows down,
// so every conversion goes through a non-zero scroll. One 1/16 step is 12 px.
const vp: Viewport = {
  width: 800,
  height: 420,
  scrollTick: 1920,
  scrollRow: 43,
  pxPerTick: 0.1,
  rowHeight: 14,
  key: 0,
  scale: 'major',
};
const xOf = (tick: number) => tickToX(tick, vp);
const yOf = (pitch: number) => pitchToY(pitch, vp) + vp.rowHeight / 2; // middle of the row
const ROW = vp.rowHeight;

let trackId: string;
let roll: Interactions;
const notes = (): readonly Note[] => getState().doc.tracks.find((t) => t.id === trackId)!.notes;

beforeEach(() => {
  newProject();
  uiStore.getState().reset();
  trackId = getState().doc.tracks.find((t) => t.type === 'melody')!.id;
  uiStore.getState().selectTrack(trackId);
  roll = createInteractions({ getTrackId: () => trackId, getNotes: notes, getViewport: () => vp });
});

const seed = (pitch: number, startTick: number, durationTick: number): Note => {
  addNote(trackId, { pitch, startTick, durationTick, velocity: 100 });
  return notes()[notes().length - 1]!;
};

/** Runs a gesture and returns the names of the store actions it committed. */
const actionsDuring = (gesture: () => void): string[] => {
  const before = getHistory().length;
  gesture();
  return getHistory()
    .slice(before)
    .map((e) => e.name);
};

/** Press, move in four steps, release. */
const drag = (x0: number, y0: number, x1: number, y1: number) => {
  roll.pointerDown(x0, y0);
  for (let i = 1; i <= 4; i++) roll.pointerMove(x0 + ((x1 - x0) * i) / 4, y0 + ((y1 - y0) * i) / 4);
  return roll.pointerUp(x1, y1);
};

describe('one gesture, one store action, at each grid division', () => {
  // Click at tick 2350: 1/16 -> 2280, 1/8 -> 2160, 1/4 -> 1920 (snapped down).
  it.each<[GridDivision, number]>([
    ['1/16', 2280],
    ['1/8', 2160],
    ['1/4', 1920],
  ])('draw at %s: one addNote at %s, one division long, velocity 100 (Req 3.2)', (div, startTick) => {
    uiStore.getState().setGridDivision(div);
    const names = actionsDuring(() => {
      roll.pointerDown(xOf(2350), yOf(64));
      expect(roll.pointerUp(xOf(2350), yOf(64))).toEqual({ ok: true });
    });
    expect(names).toEqual(['addNote']);
    expect(notes()).toEqual([
      expect.objectContaining({ pitch: 64, startTick, durationTick: gridTicks(div), velocity: DEFAULT_VELOCITY }),
    ]);
  });

  // Note at 2400, dragged 330 ticks right to 2730: 1/16 -> 2760, 1/8 -> 2640, 1/4 -> 2880 (nearest).
  it.each<[GridDivision, number]>([
    ['1/16', 2760],
    ['1/8', 2640],
    ['1/4', 2880],
  ])('move at %s: one moveNotes to %s and two rows up, length kept (Req 3.3)', (div, startTick) => {
    const n = seed(60, 2400, 480);
    uiStore.getState().setGridDivision(div);
    const names = actionsDuring(() => {
      expect(drag(xOf(2460), yOf(60), xOf(2460) + 33, yOf(60) - 2 * ROW)).toEqual({ ok: true });
    });
    expect(names).toEqual(['moveNotes']);
    expect(notes()).toEqual([{ ...n, startTick, pitch: 62 }]);
  });

  // 480-tick note, right edge dragged 330 ticks to 810: 1/16 -> 840, 1/8 -> 720, 1/4 -> 960.
  it.each<[GridDivision, number]>([
    ['1/16', 840],
    ['1/8', 720],
    ['1/4', 960],
  ])('resize at %s: one resizeNote to %s, start and pitch kept even with vertical drift (Req 3.5)', (div, d) => {
    const n = seed(60, 1920, 480); // x 0..48, handle 42..48
    uiStore.getState().setGridDivision(div);
    const names = actionsDuring(() => {
      expect(drag(45, yOf(60), 45 + 33, yOf(60) + 2 * ROW)).toEqual({ ok: true });
    });
    expect(names).toEqual(['resizeNote']);
    expect(notes()).toEqual([{ ...n, durationTick: d }]);
    expect(d % gridTicks(div)).toBe(0);
  });

  it.each<GridDivision>(['1/16', '1/8', '1/4'])('resize at %s never goes below one division (Req 3.5)', (div) => {
    seed(60, 1920, 1920); // one bar: x 0..192, handle 186..192
    uiStore.getState().setGridDivision(div);
    expect(actionsDuring(() => drag(189, yOf(60), 189 - 400, yOf(60)))).toEqual(['resizeNote']);
    expect(notes()[0]!.durationTick).toBe(gridTicks(div));
  });
});

describe('gestures that commit nothing', () => {
  it('a press on a note released within the drag threshold only selects it, even with the draw tool', () => {
    const n = seed(60, 2400, 480);
    const names = actionsDuring(() => {
      roll.pointerDown(xOf(2460), yOf(60));
      roll.pointerMove(xOf(2460) + DRAG_THRESHOLD_PX - 1, yOf(60));
      expect(roll.phase).toBe('pressing');
      expect(roll.pointerUp(xOf(2460) + DRAG_THRESHOLD_PX - 1, yOf(60))).toBeNull();
    });
    expect(names).toEqual([]);
    expect(notes()).toEqual([n]);
    expect(uiStore.getState().selectedNoteIds).toEqual([n.id]);
  });

  it('a drag that snaps back to the original position or length commits nothing', () => {
    const moved = seed(60, 2400, 480); // x 48..96
    const resized = seed(70, 1920, 480); // x 0..48, handle 42..48
    // 40 ticks right is nearer to 2400 than to 2520; 35 ticks longer still rounds to 480.
    expect(actionsDuring(() => expect(drag(xOf(2460), yOf(60), xOf(2460) + 4, yOf(60))).toBeNull())).toEqual([]);
    expect(actionsDuring(() => expect(drag(45, yOf(70), 45 + 3.5, yOf(70))).toBeNull())).toEqual([]);
    expect(notes()).toEqual([moved, resized]);
  });

  it('a click on an empty cell with the select tool adds nothing and clears the selection', () => {
    const n = seed(60, 2400, 480);
    uiStore.getState().setSelectedNoteIds([n.id]);
    uiStore.getState().setTool('select');
    const names = actionsDuring(() => {
      roll.pointerDown(xOf(2350), yOf(64));
      expect(roll.pointerUp(xOf(2350), yOf(64))).toBeNull();
    });
    expect(names).toEqual([]);
    expect(uiStore.getState().selectedNoteIds).toEqual([]);
  });

  it('with no Track selected, or outside the grid, a press is ignored', () => {
    const noTrack = createInteractions({ getTrackId: () => null, getNotes: notes, getViewport: () => vp });
    noTrack.pointerDown(xOf(2350), yOf(64));
    expect(noTrack.phase).toBe('idle');
    expect(noTrack.pointerUp(xOf(2350), yOf(64))).toBeNull();
    roll.pointerDown(xOf(2350), vp.height + 1);
    expect(roll.phase).toBe('idle');
    expect(roll.pointerUp(xOf(2350), vp.height + 1)).toBeNull();
    expect(getHistory()).toHaveLength(0);
  });
});
