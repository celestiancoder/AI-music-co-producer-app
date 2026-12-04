// Task 12.5: piano roll geometry (Req 3.2, 3.3, 3.5).
// Coordinate conversion at every grid division (PPQ 480) and the edges used by hit testing:
// the 6 px resize handle, note borders, row borders and the "outside" cases.
// Pure functions only. Drawing goes to a recording fake 2D context, never a real canvas.
import { describe, expect, it } from 'vitest';
import { gridTicks, snapDown } from '../../domain/snap';
import { PPQ } from '../../domain/ticks';
import type { GridDivision, Note } from '../../domain/types';
import { RESIZE_HANDLE_PX, hitTest, type HitResult } from './hit';
import { MAX_PITCH, drawNotes, pitchToY, tickToX, xToTick, yToPitch, type DrawContext, type Viewport } from './render';

// Binary-exact scale, so pixel edges compare exactly: 1/16 = 15 px, 1/8 = 30 px, 1/4 = 60 px, rows are 16 px.
// Scrolled half a bar right (tick 960 at x 0) and 40 rows down (pitch 87 is the top row).
const vp = (over: Partial<Viewport> = {}): Viewport => ({
  width: 800,
  height: 400,
  scrollTick: 960,
  scrollRow: 40,
  pxPerTick: 0.125,
  rowHeight: 16,
  key: 0,
  scale: 'major',
  ...over,
});

const note = (id: string, pitch: number, startTick: number, durationTick: number): Note => ({
  id,
  pitch,
  startTick,
  durationTick,
  velocity: 100,
});

const DIVISIONS: readonly GridDivision[] = ['1/4', '1/8', '1/16'];
const CELL_PX: Record<GridDivision, number> = { '1/4': 60, '1/8': 30, '1/16': 15 };

describe('coordinate conversion', () => {
  it('the 1/4, 1/8 and 1/16 divisions are 480, 240 and 120 ticks at PPQ 480', () => {
    expect(DIVISIONS.map(gridTicks)).toEqual([PPQ, PPQ / 2, PPQ / 4]);
  });

  it.each(DIVISIONS)('%s grid lines sit one cell apart and convert back to the same tick', (div) => {
    const v = vp();
    const g = gridTicks(div);
    for (let tick = v.scrollTick; tick <= v.scrollTick + v.width / v.pxPerTick; tick += g) {
      const x = tickToX(tick, v);
      expect(x).toBe(((tick - v.scrollTick) / g) * CELL_PX[div]);
      expect(xToTick(x, v)).toBe(tick);
    }
  });

  it.each(DIVISIONS)('%s: a point anywhere inside a cell snaps down to the cell start (Req 3.2)', (div) => {
    const v = vp();
    const g = gridTicks(div);
    const cell = CELL_PX[div];
    for (let left = 0; left + cell <= v.width; left += cell) {
      const cellStart = xToTick(left, v);
      for (const x of [left, left + cell / 2, left + cell - 0.01]) {
        expect(snapDown(xToTick(x, v), g)).toBe(cellStart);
      }
    }
  });

  it.each([0, 40, 43.5])('every pitch owns one row, top edge included (scrollRow %s)', (scrollRow) => {
    const v = vp({ scrollRow });
    for (let pitch = 0; pitch <= MAX_PITCH; pitch++) {
      const top = pitchToY(pitch, v);
      if (pitch < MAX_PITCH) expect(pitchToY(pitch + 1, v)).toBe(top - v.rowHeight); // higher pitch is one row up
      expect(yToPitch(top, v)).toBe(pitch);
      expect(yToPitch(top + v.rowHeight - 0.01, v)).toBe(pitch);
      expect(yToPitch(top + v.rowHeight, v)).toBe(pitch - 1);
    }
    if (scrollRow === 0) expect(pitchToY(MAX_PITCH, v)).toBe(0);
  });
});

describe('hitTest edges', () => {
  // Note at pitch 80, ticks 1440..1920: x 60..120, y 112..128.
  const a = note('a', 80, 1440, 480);
  const hit = (x: number, y: number, notes: readonly Note[] = [a], v: Viewport = vp()): HitResult =>
    hitTest(notes, v, x, y);
  const midY = 120;

  it('the resize handle is exactly the right 6 px of the note, and the right edge is outside it', () => {
    expect(RESIZE_HANDLE_PX).toBe(6);
    expect(hit(60, midY)).toEqual({ kind: 'note', part: 'body', note: a });
    expect(hit(113.99, midY)).toMatchObject({ kind: 'note', part: 'body' });
    expect(hit(114, midY)).toMatchObject({ kind: 'note', part: 'resize' });
    expect(hit(119.99, midY)).toMatchObject({ kind: 'note', part: 'resize' });
    expect(hit(120, midY)).toEqual({ kind: 'empty', tick: 1920, pitch: 80 });
    expect(hit(59.99, midY)).toMatchObject({ kind: 'empty', pitch: 80 });
  });

  it('a note covers its row from the top edge to just above the next row', () => {
    expect(hit(90, 112)).toMatchObject({ kind: 'note', note: { id: 'a' } });
    expect(hit(90, 127.99)).toMatchObject({ kind: 'note', note: { id: 'a' } });
    expect(hit(90, 128)).toMatchObject({ kind: 'empty', pitch: 79 });
    expect(hit(90, 111.99)).toMatchObject({ kind: 'empty', pitch: 81 });
  });

  it.each([
    // [px per tick, note width px, handle px]
    [0.125, 15, 6], // a 1/16 note at the normal scale keeps the full 6 px handle
    [0.0625, 7.5, 3.75], // zoomed out: the handle shrinks to half the note so some body is left
  ])('a 1/16 note at %s px/tick: width %s px, handle %s px', (pxPerTick, width, handle) => {
    const v = vp({ pxPerTick, scrollTick: 0 });
    const n = note('n', 80, 0, gridTicks('1/16'));
    expect(hit(width - handle - 0.01, midY, [n], v)).toMatchObject({ kind: 'note', part: 'body' });
    expect(hit(width - handle, midY, [n], v)).toMatchObject({ kind: 'note', part: 'resize' });
    expect(hit(width - 0.01, midY, [n], v)).toMatchObject({ kind: 'note', part: 'resize' });
    expect(hit(width, midY, [n], v).kind).toBe('empty');
  });

  it('a note partly scrolled off the left keeps its handle at its real right edge', () => {
    // Ticks 720..1200 with tick 960 at x 0: x -30..30.
    const c = note('c', 80, 720, 480);
    expect(hit(0, midY, [c])).toMatchObject({ kind: 'note', part: 'body' });
    expect(hit(23.99, midY, [c])).toMatchObject({ kind: 'note', part: 'body' });
    expect(hit(24, midY, [c])).toMatchObject({ kind: 'note', part: 'resize' });
  });

  it('an empty cell reports the raw tick (snapped later by the gesture) and the row pitch', () => {
    // x 100 -> 960 + 800 = 1760, y 200 -> row 52 -> pitch 75.
    expect(hit(100, 200)).toEqual({ kind: 'empty', tick: 1760, pitch: 75 });
  });

  it('is outside off the canvas, above pitch 127, below pitch 0 and before tick 0', () => {
    for (const [x, y] of [
      [-0.01, 10],
      [800.01, 10],
      [10, -0.01],
      [10, 400.01],
    ] as const) {
      expect(hit(x, y).kind).toBe('outside');
    }
    const high = vp({ scrollRow: -2 }); // rows -2 and -1 would be pitches 129 and 128
    expect(hit(10, 31.99, [], high).kind).toBe('outside');
    expect(hit(10, 32, [], high)).toMatchObject({ kind: 'empty', pitch: 127 });
    const low = vp({ scrollRow: 110 }); // pitch 0 is y 272..288
    expect(hit(10, 287.99, [], low)).toMatchObject({ kind: 'empty', pitch: 0 });
    expect(hit(10, 288, [], low).kind).toBe('outside');
    const early = vp({ scrollTick: -480 }); // tick 0 is x 60
    expect(hit(59.99, 10, [], early).kind).toBe('outside');
    expect(hit(60, 10, [], early)).toMatchObject({ kind: 'empty', tick: 0 });
  });
});

describe('render and hit testing agree', () => {
  /** Records every fillRect, so the test can hit-test the rectangles that were actually drawn. */
  const recorder = () => {
    const rects: Array<[number, number, number, number]> = [];
    const ctx = {
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      fillRect: (x: number, y: number, w: number, h: number) => rects.push([x, y, w, h]),
      strokeRect: () => undefined,
      clearRect: () => undefined,
      setTransform: () => undefined,
    };
    return { ctx: ctx as unknown as DrawContext, rects };
  };

  it('every drawn note rectangle hits its note, body on the left and resize handle on the right', () => {
    const v = vp();
    const notes = [
      note('q', 84, 960, gridTicks('1/4')),
      note('e', 76, 1680, gridTicks('1/8')),
      note('s', 72, 2400, gridTicks('1/16')),
    ];
    const { ctx, rects } = recorder();
    drawNotes(ctx, v, notes);
    expect(rects).toHaveLength(notes.length);
    rects.forEach(([x, y, w, h], i) => {
      const id = notes[i]!.id;
      expect(hitTest(notes, v, x + 1, y + h / 2)).toMatchObject({ kind: 'note', part: 'body', note: { id } });
      expect(hitTest(notes, v, x + w - 1, y + h / 2)).toMatchObject({ kind: 'note', part: 'resize', note: { id } });
      expect(hitTest(notes, v, x + w, y + h / 2).kind).toBe('empty');
    });
  });
});
