// Pure layout for the Pattern_Thumbnail (Req 8.17, 8.18, 8.20, 8.21). No React, no DOM.
// The component draws one <rect> per entry in `marks`; `background` is never counted as a mark.
import type { CandidatePattern, DrumLane, Layer } from '../../domain/types';
import { barTicks } from '../../domain/ticks';
import { TRACK_COLOURS } from '../../ui/theme';

export interface ThumbRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ThumbnailGeometry {
  kind: 'notes' | 'drums';
  width: number;
  height: number;
  /** One per Note, or one per distinct active Step. */
  marks: ThumbRect[];
  /** Bar lines (notes) or inactive cells (drums). */
  background: ThumbRect[];
}

export interface ThumbSize {
  width: number;
  height: number;
}

/**
 * Layer colours: drums orange, bass blue, chords purple, melody green. They come from the shared
 * theme (src/ui/theme.ts), so the thumbnail matches the track chips, drum grid and piano roll.
 */
export const LAYER_COLOURS: Record<Layer, string> = {
  drums: TRACK_COLOURS.drums,
  bass: TRACK_COLOURS.bass,
  chords: TRACK_COLOURS.chords,
  melody: TRACK_COLOURS.melody,
};

/** Drum lanes from top row to bottom row. */
export const DRUM_ROWS: readonly DrumLane[] = ['open_hat', 'closed_hat', 'snare', 'kick'];

const MIN_SPAN = 12;
const MIN_MARK_W = 2;
const MIN_MARK_H = 3;
const BAR_LINE_W = 1;

const clamp = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), hi);

/** Distinct, in-range step indexes of a lane. */
function validSteps(indexes: number[], stepCount: number): number[] {
  return [...new Set(indexes)].filter((i) => Number.isInteger(i) && i >= 0 && i < stepCount);
}

/**
 * Notes: x = tick / loopTicks * width, so the loop spans the full width. Pitch is scaled to the
 * pattern's own range (at least 12 rows, extra rows split above and below); higher pitch is
 * higher on screen. Every Note yields exactly one mark. A note that runs past the loop end is
 * cut at the right edge. A note that starts at or after the loop end is not dropped (the count
 * must stay one per note); it is pinned to the right edge as a minimum-width mark.
 *
 * Drums: stepCount columns by 4 lane rows. One inset mark per distinct active step; every
 * inactive cell goes to `background`. Out-of-range step indexes are skipped.
 */
export function thumbnailGeometry(
  pattern: CandidatePattern,
  loopBars: number,
  size: ThumbSize,
): ThumbnailGeometry {
  const { width, height } = size;
  if (pattern.kind === 'drums') return drumGeometry(pattern, width, height);

  const bars = Math.max(1, Math.floor(loopBars) || 1);
  const loopTicks = bars * barTicks;
  const marks: ThumbRect[] = [];
  const notes = pattern.notes;

  if (notes.length > 0) {
    const pitches = notes.map((n) => n.pitch);
    const lo = Math.min(...pitches);
    const hi = Math.max(...pitches);
    const used = hi - lo + 1;
    const span = Math.max(MIN_SPAN, used);
    const topPitch = hi + Math.floor((span - used) / 2);
    const rowH = height / span;
    const h = Math.min(Math.max(MIN_MARK_H, rowH - 1), height);

    for (const n of notes) {
      const minW = Math.min(MIN_MARK_W, width);
      const x = clamp((n.startTick / loopTicks) * width, 0, width - minW);
      const w = Math.min(Math.max(minW, (n.durationTick / loopTicks) * width), width - x);
      const y = clamp((topPitch - n.pitch) * rowH, 0, height - h);
      marks.push({ x, y, w, h });
    }
  }

  const background: ThumbRect[] = [];
  for (let b = 1; b < bars; b++) {
    background.push({ x: (b / bars) * width - BAR_LINE_W / 2, y: 0, w: BAR_LINE_W, h: height });
  }
  return { kind: 'notes', width, height, marks, background };
}

function drumGeometry(
  pattern: Extract<CandidatePattern, { kind: 'drums' }>,
  width: number,
  height: number,
): ThumbnailGeometry {
  const { stepCount } = pattern;
  const cellW = width / stepCount;
  const cellH = height / DRUM_ROWS.length;
  const inset = Math.min(1, cellW / 4, cellH / 4);
  const marks: ThumbRect[] = [];
  const background: ThumbRect[] = [];

  DRUM_ROWS.forEach((lane, row) => {
    const active = new Set(validSteps(pattern.steps[lane] ?? [], stepCount));
    for (let col = 0; col < stepCount; col++) {
      const rect = {
        x: col * cellW + inset,
        y: row * cellH + inset,
        w: cellW - 2 * inset,
        h: cellH - 2 * inset,
      };
      (active.has(col) ? marks : background).push(rect);
    }
  });
  return { kind: 'drums', width, height, marks, background };
}

const LAYER_LABEL: Record<Layer, string> = {
  drums: 'Drums',
  bass: 'Bass',
  chords: 'Chords',
  melody: 'Melody',
};

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/**
 * Text alternative: layer, count and length in bars, with no MIDI numbers or ticks.
 * e.g. "Bass pattern, 8 notes across 4 bars", "Drums pattern, 1 active step across 1 bar".
 * Argument order follows design.md: (layer, pattern, loopBars).
 */
export function describePattern(layer: Layer, pattern: CandidatePattern, loopBars: number): string {
  const bars = Math.max(1, Math.floor(loopBars) || 1);
  const count =
    pattern.kind === 'drums'
      ? DRUM_ROWS.reduce(
          (sum, lane) => sum + validSteps(pattern.steps[lane] ?? [], pattern.stepCount).length,
          0,
        )
      : pattern.notes.length;
  const what = pattern.kind === 'drums' ? plural(count, 'active step', 'active steps') : plural(count, 'note', 'notes');
  return `${LAYER_LABEL[layer]} pattern, ${what} across ${plural(bars, 'bar', 'bars')}`;
}
