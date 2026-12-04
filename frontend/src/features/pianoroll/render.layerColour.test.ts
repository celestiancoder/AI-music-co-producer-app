// Task 39.3: piano-roll notes use the selected track's layer colour from the shared theme.
import { describe, expect, it } from 'vitest';
import type { Note } from '../../domain/types';
import { TRACK_COLOURS } from '../../ui/theme';
import { COLORS, drawNotes, type DrawContext, type Viewport } from './render';

const vp: Viewport = {
  width: 400,
  height: 200,
  scrollTick: 0,
  scrollRow: 40,
  pxPerTick: 0.1,
  rowHeight: 10,
  key: 0,
  scale: 'major',
};

/** Records the fill colour of every fillRect call. */
function recorder() {
  const fills: string[] = [];
  const ctx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    fillRect() {
      fills.push(String(ctx.fillStyle));
    },
    strokeRect() {},
    clearRect() {},
    setTransform() {},
  } as unknown as DrawContext;
  return { ctx, fills };
}

const note = (id: string): Note => ({ id, pitch: 80, startTick: 0, durationTick: 480, velocity: 100 });

describe('drawNotes layer colour', () => {
  it('fills notes with the given layer colour and keeps selected notes white', () => {
    const { ctx, fills } = recorder();
    drawNotes(ctx, vp, [note('a'), note('b')], new Set(['b']), TRACK_COLOURS.bass);
    expect(fills).toEqual([TRACK_COLOURS.bass, COLORS.noteSelected]);
  });

  it('defaults to the melody colour', () => {
    const { ctx, fills } = recorder();
    drawNotes(ctx, vp, [note('a')]);
    expect(fills).toEqual([TRACK_COLOURS.melody]);
  });
});
