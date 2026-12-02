import type { GridDivision, Note } from './types';

/** Grid division as a tick length. */
export const gridTicks = (div: GridDivision): number =>
  ({ '1/4': 480, '1/8': 240, '1/16': 120 })[div];

/** Snap to the grid line at or before the tick (draw tool). */
export const snapDown = (tick: number, g: number): number => Math.floor(tick / g) * g;

/** Snap to the nearest grid line (drag). */
export const snapNearest = (tick: number, g: number): number => Math.round(tick / g) * g;

export const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/**
 * New start and pitch after a drag. `dRows` is the number of pitch rows dragged
 * downward (screen rows), so a positive value lowers the pitch.
 * Start is clamped to >= 0 and pitch to 0..127.
 */
export const moveNote = (
  n: Pick<Note, 'startTick' | 'pitch'>,
  dxTicks: number,
  dRows: number,
  g: number,
): { startTick: number; pitch: number } => ({
  startTick: Math.max(0, snapNearest(n.startTick + dxTicks, g)),
  pitch: clamp(n.pitch - dRows, 0, 127),
});

/** New duration after dragging the right edge: a whole multiple of g, at least g. */
export const resizeNote = (
  n: Pick<Note, 'durationTick'>,
  dxTicks: number,
  g: number,
): { durationTick: number } => ({
  durationTick: Math.max(g, Math.round((n.durationTick + dxTicks) / g) * g),
});
