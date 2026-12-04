import { describe, expect, it } from 'vitest';
import {
  BAR_LINE_WIDTH,
  BEAT_LINE_WIDTH,
  COLORS,
  cappedDevicePixelRatio,
  drawGrid,
  drawNotes,
  drawOverlay,
  pitchToY,
  revealScrollRow,
  setupCanvas,
  tickToX,
  visibleRange,
  xToTick,
  yToPitch,
  type DrawContext,
  type Viewport,
} from './render';
import type { Note } from '../../domain/types';

interface Call {
  op: 'fillRect' | 'strokeRect' | 'clearRect';
  args: [number, number, number, number];
  fill: string;
}

/** Fake context that records rectangle calls together with the fill color in effect. */
const recorder = () => {
  const calls: Call[] = [];
  const transforms: number[][] = [];
  const ctx = {
    fillStyle: '' as string,
    strokeStyle: '' as string,
    lineWidth: 1,
    fillRect: (...args: Call['args']) =>
      calls.push({ op: 'fillRect', args, fill: String(ctx.fillStyle) }),
    strokeRect: (...args: Call['args']) =>
      calls.push({ op: 'strokeRect', args, fill: String(ctx.strokeStyle) }),
    clearRect: (...args: Call['args']) => calls.push({ op: 'clearRect', args, fill: '' }),
    setTransform: (...args: number[]) => transforms.push(args),
  };
  return { ctx: ctx as unknown as DrawContext, calls, transforms };
};

// 10 bars wide at 0.1 px/tick would be 1920 px; keep it small: 400 x 200 px.
const vp = (over: Partial<Viewport> = {}): Viewport => ({
  width: 400,
  height: 200,
  scrollTick: 0,
  scrollRow: 40, // top row is pitch 87
  pxPerTick: 0.1,
  rowHeight: 10,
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

describe('coordinates', () => {
  it('maps ticks and pitches to pixels and back', () => {
    const v = vp({ scrollTick: 480 });
    expect(tickToX(480, v)).toBe(0);
    expect(tickToX(1920, v)).toBeCloseTo(144);
    expect(xToTick(144, v)).toBeCloseTo(1920);
    // y = (127 - pitch - scrollRow) * rowHeight
    expect(pitchToY(87, v)).toBe(0);
    expect(pitchToY(86, v)).toBe(10);
    expect(yToPitch(5, v)).toBe(87);
    expect(yToPitch(15, v)).toBe(86);
  });

  it('computes the visible tick and pitch range', () => {
    expect(visibleRange(vp())).toEqual({ tickStart: 0, tickEnd: 4000, pitchLow: 68, pitchHigh: 87 });
  });

  it('clamps the visible pitches to 0..127', () => {
    const r = visibleRange(vp({ scrollRow: -5, height: 5000 }));
    expect(r.pitchHigh).toBe(127);
    expect(r.pitchLow).toBe(0);
  });
});

describe('devicePixelRatio', () => {
  it('is capped at 2 and never below 1', () => {
    expect(cappedDevicePixelRatio(3)).toBe(2);
    expect(cappedDevicePixelRatio(1.5)).toBe(1.5);
    expect(cappedDevicePixelRatio(0.5)).toBe(1);
    expect(cappedDevicePixelRatio(Number.NaN)).toBe(1);
  });

  it('sizes the backing store and scales the context', () => {
    const { ctx, transforms } = recorder();
    const canvas = { width: 0, height: 0 };
    const ratio = setupCanvas(canvas, ctx, 400, 200, 3);
    expect(ratio).toBe(2);
    expect(canvas).toEqual({ width: 800, height: 400 });
    expect(transforms).toEqual([[2, 0, 0, 2, 0, 0]]);
  });
});

describe('drawGrid', () => {
  it('shades only visible in-scale rows', () => {
    const { ctx, calls } = recorder();
    drawGrid(ctx, vp());
    const rows = calls.filter(
      (c) => c.op === 'fillRect' && c.args[2] === 400 && (c.fill === COLORS.inScaleRow || c.fill === COLORS.rootRow),
    );
    // Pitches 68..87 are visible; C major has 7 of 12 pitch classes: 20 rows -> count them.
    const inScale = [68, 69, 70, 71, 72, 73, 74, 75, 76, 77, 78, 79, 80, 81, 82, 83, 84, 85, 86, 87].filter(
      (p) => [0, 2, 4, 5, 7, 9, 11].includes(p % 12),
    );
    expect(rows).toHaveLength(inScale.length);
    for (const r of rows) expect(r.args[1]).toBeGreaterThanOrEqual(0);
    // Root rows (C = 72, 84) get the root color.
    expect(rows.filter((r) => r.fill === COLORS.rootRow).map((r) => r.args[1])).toEqual([
      pitchToY(72, vp()),
      pitchToY(84, vp()),
    ]);
  });

  it('draws beat lines every 480 ticks and heavier lines on bar boundaries', () => {
    const { ctx, calls } = recorder();
    drawGrid(ctx, vp());
    const lines = calls.filter((c) => c.op === 'fillRect' && c.args[3] === 200 && c.args[1] === 0);
    const bars = lines.filter((c) => c.fill === COLORS.barLine);
    const beats = lines.filter((c) => c.fill === COLORS.beatLine);
    // Visible ticks 0..4000: beats at 0, 480, ... 3840 (9 lines up to 4000 plus 4320 edge check).
    expect(bars.map((c) => c.args[2])).toEqual(bars.map(() => BAR_LINE_WIDTH));
    expect(beats.map((c) => c.args[2])).toEqual(beats.map(() => BEAT_LINE_WIDTH));
    // Bars at ticks 0, 1920, 3840 -> x = 0, 192, 384 (centered on the line).
    expect(bars.map((c) => c.args[0] + c.args[2] / 2)).toEqual([0, 192, 384]);
    expect(beats.map((c) => Math.round(c.args[0] + c.args[2] / 2))).toEqual([48, 96, 144, 240, 288, 336]);
  });

  it('draws nothing outside the viewport horizontally', () => {
    const { ctx, calls } = recorder();
    drawGrid(ctx, vp({ scrollTick: 100_000 }));
    const lines = calls.filter((c) => c.fill === COLORS.barLine || c.fill === COLORS.beatLine);
    // Only a handful of lines, not one per beat from tick 0.
    expect(lines.length).toBeLessThan(20);
    for (const l of lines) expect(l.args[0]).toBeGreaterThanOrEqual(-BAR_LINE_WIDTH / 2);
  });
});

describe('drawNotes', () => {
  it('draws only notes inside the viewport, using selection color', () => {
    const { ctx, calls } = recorder();
    const notes = [
      note('a', 80, 0, 480), // visible
      note('b', 80, 50_000, 480), // far right
      note('c', 10, 0, 480), // far below
      note('d', 70, 3900, 480), // visible, partly past right edge
    ];
    drawNotes(ctx, vp(), notes, new Set(['d']));
    const rects = calls.filter((c) => c.op === 'fillRect');
    expect(rects).toHaveLength(2);
    expect(rects[0]).toMatchObject({ fill: COLORS.note, args: [0, pitchToY(80, vp()), 48, 10] });
    expect(rects[1]).toMatchObject({ fill: COLORS.noteSelected });
    expect(rects[1]!.args[0]).toBeCloseTo(390);
  });
});

describe('revealScrollRow (Req 8.25)', () => {
  // 420px / 14px = 30 visible rows.
  it('keeps the scroll when the pitches are already visible', () => {
    expect(revealScrollRow([80, 84], 43, 420, 14)).toBe(43);
  });
  it('centres low bass notes that were off-screen', () => {
    const row = revealScrollRow([36, 38], 43, 420, 14);
    expect(row).toBeCloseTo((127 - 38 + 127 - 36 + 1) / 2 - 15);
    const y = pitchToY(36, vp({ scrollRow: row, rowHeight: 14 }));
    expect(y).toBeGreaterThanOrEqual(0);
    expect(y + 14).toBeLessThanOrEqual(420);
  });
  it('aligns the top for a range taller than the view, clamps, and ignores empty input', () => {
    expect(revealScrollRow([0, 127], 10, 420, 14)).toBe(0);
    expect(revealScrollRow([0], 0, 420, 14)).toBe(127 + 1 - 30);
    expect(revealScrollRow([], 12, 420, 14)).toBe(12);
  });
});

describe('drawOverlay', () => {
  it('draws the playhead at its tick position', () => {
    const { ctx, calls } = recorder();
    drawOverlay(ctx, vp(), 1920);
    const rects = calls.filter((c) => c.op === 'fillRect');
    expect(rects).toEqual([{ op: 'fillRect', args: [191, 0, 2, 200], fill: COLORS.playhead }]);
  });

  it('skips the playhead when it is off screen or null', () => {
    const a = recorder();
    drawOverlay(a.ctx, vp(), 999_999);
    const b = recorder();
    drawOverlay(b.ctx, vp(), null);
    expect(a.calls.filter((c) => c.op === 'fillRect')).toHaveLength(0);
    expect(b.calls.filter((c) => c.op === 'fillRect')).toHaveLength(0);
  });

  it('draws a normalized drag rectangle', () => {
    const { ctx, calls } = recorder();
    drawOverlay(ctx, vp(), null, { startTick: 960, endTick: 480, pitchA: 80, pitchB: 82 });
    const fill = calls.find((c) => c.op === 'fillRect')!;
    expect(fill.args).toEqual([48, pitchToY(82, vp()), 48, 30]);
    expect(calls.some((c) => c.op === 'strokeRect')).toBe(true);
  });
});
