// Theme values for code that draws on canvas or SVG (the piano roll and the Pattern_Thumbnail).
// CSS uses the custom properties in theme.css. Both files hold the same hex values, and
// theme.test.ts fails if they drift apart, so change a colour in both places.
import type { TrackType } from '../domain/types';

/** The single accent colour for primary actions. Same as --color-accent. */
export const ACCENT = '#ff6b57';

/**
 * One colour per layer (track type), used for the track chips, piano-roll notes, drum cells,
 * suggestion card bars and thumbnail marks. Same as the --layer-* properties in theme.css.
 */
export const TRACK_COLOURS: Readonly<Record<TrackType, string>> = {
  drums: '#fb923c',
  bass: '#60a5fa',
  chords: '#c084fc',
  melody: '#4ade80',
  lead: '#f472b6',
};

/** Colour for a track type. Falls back to the melody colour when nothing is selected. */
export function trackColour(type: TrackType | null | undefined): string {
  return type ? TRACK_COLOURS[type] : TRACK_COLOURS.melody;
}

/** BeatBars colours, centre line outward: red, the accent, orange, yellow. Same as the --beat-* properties. */
export const BEAT_COLOURS = {
  red: '#e5322d',
  accent: ACCENT,
  orange: '#ff9a3c',
  yellow: '#ffd23f',
  star: '#ffe9cf',
  /** Bars turn light orange, then near white, toward the horizontal middle. */
  light: '#ffd9c2',
  white: '#fff3ea',
} as const;

/** Piano-roll canvas colours on the dark studio background. */
export const CANVAS_COLOURS = {
  background: '#121318',
  inScaleRow: '#1a1c22',
  rootRow: '#252833',
  beatLine: '#2b2e38',
  barLine: '#4d5261',
  /** Selected notes are white, so selection does not depend on telling two hues apart. */
  noteSelected: '#ffffff',
  playhead: ACCENT,
  dragFill: 'rgba(255, 107, 87, 0.2)',
  dragStroke: ACCENT,
} as const;
