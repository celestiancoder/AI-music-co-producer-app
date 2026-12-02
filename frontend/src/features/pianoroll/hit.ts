// Piano roll hit testing. Pure: notes + viewport + pointer position in, a description of what is under the pointer out.
// Notes are scanned newest first (last in the array), so the note drawn on top wins.
import type { Note } from '../../domain/types';
import { MAX_PITCH, pitchToY, tickToX, xToTick, yToPitch, type Viewport } from './render';

/** The right 6 px of a note is the resize handle (design.md, "Hit testing"). */
export const RESIZE_HANDLE_PX = 6;

export type HitResult =
  | { kind: 'note'; part: 'body' | 'resize'; note: Note }
  | { kind: 'empty'; tick: number; pitch: number }
  | { kind: 'outside' };

/**
 * What is under the pointer at (x, y), in canvas CSS pixels.
 * 'outside' means the pointer is off the canvas, above pitch 127, below pitch 0 or left of tick 0.
 */
export function hitTest(notes: readonly Note[], vp: Viewport, x: number, y: number): HitResult {
  if (x < 0 || y < 0 || x > vp.width || y > vp.height) return { kind: 'outside' };

  for (let i = notes.length - 1; i >= 0; i--) {
    const note = notes[i]!;
    const left = tickToX(note.startTick, vp);
    const width = note.durationTick * vp.pxPerTick;
    const top = pitchToY(note.pitch, vp);
    if (x < left || x >= left + width || y < top || y >= top + vp.rowHeight) continue;
    // A very short note keeps some body, so the handle never takes more than half of it.
    const handle = Math.min(RESIZE_HANDLE_PX, width / 2);
    return { kind: 'note', part: x >= left + width - handle ? 'resize' : 'body', note };
  }

  const pitch = yToPitch(y, vp);
  const tick = xToTick(x, vp);
  if (pitch < 0 || pitch > MAX_PITCH || tick < 0) return { kind: 'outside' };
  return { kind: 'empty', tick, pitch };
}
