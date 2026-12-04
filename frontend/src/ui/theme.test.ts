// Task 39.3: the dark studio theme. theme.css (CSS custom properties) and theme.ts (canvas and SVG)
// must hold the same colours, and the main colour pairs must meet WCAG AA contrast.
import { describe, expect, it } from 'vitest';
import type { TrackType } from '../domain/types';
import { ACCENT, BEAT_COLOURS, CANVAS_COLOURS, TRACK_COLOURS, trackColour } from './theme';

// Vitest blanks CSS imports (even with ?raw), so the stylesheet is read from disk. The module name is
// a variable and import.meta is cast because the project has no Node type definitions.
const nodeFs: string = 'node:fs';
const { readFileSync } = (await import(/* @vite-ignore */ nodeFs)) as {
  readFileSync(path: string, encoding: 'utf8'): string;
};
const { dirname } = import.meta as unknown as { dirname: string };
const themeCss = readFileSync(`${dirname}/theme.css`, 'utf8');

/** Every `--name: #rrggbb` declaration in the stylesheet. */
function readTokens(css: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of css.matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{6})\b/g)) {
    if (m[1] && m[2]) out.set(m[1], m[2].toLowerCase());
  }
  return out;
}

const tokens = readTokens(themeCss);
function token(name: string): string {
  const value = tokens.get(name);
  if (!value) throw new Error(`theme.css has no --${name}`);
  return value;
}

/** WCAG 2.1 relative luminance and contrast ratio. */
function luminance(hex: string): number {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string): number {
  const [la, lb] = [luminance(a), luminance(b)];
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

const TYPES: TrackType[] = ['drums', 'bass', 'chords', 'melody', 'lead'];
const SURFACES = ['color-bg', 'color-chrome', 'color-surface', 'color-surface-2', 'color-surface-3', 'color-input', 'color-sidebar'];

describe('theme.css and theme.ts agree', () => {
  it('has the same layer colour for every track type', () => {
    for (const type of TYPES) expect(token(`layer-${type}`)).toBe(TRACK_COLOURS[type]);
  });

  it('has the same accent colour, also used for the playhead', () => {
    expect(token('color-accent')).toBe(ACCENT);
    expect(CANVAS_COLOURS.playhead).toBe(ACCENT);
  });

  it('has the same BeatBars colours', () => {
    expect(token('beat-red')).toBe(BEAT_COLOURS.red);
    expect(token('beat-orange')).toBe(BEAT_COLOURS.orange);
    expect(token('beat-yellow')).toBe(BEAT_COLOURS.yellow);
    expect(token('beat-star')).toBe(BEAT_COLOURS.star);
    expect(token('beat-light')).toBe(BEAT_COLOURS.light);
    expect(token('beat-white')).toBe(BEAT_COLOURS.white);
  });

  it('gives each track type its own colour, and falls back to melody', () => {
    expect(new Set(TYPES.map((t) => TRACK_COLOURS[t])).size).toBe(TYPES.length);
    expect(trackColour(null)).toBe(TRACK_COLOURS.melody);
    expect(trackColour('lead')).toBe(TRACK_COLOURS.lead);
  });
});

describe('contrast meets WCAG AA', () => {
  it('normal and muted text reach 4.5:1 on every surface', () => {
    for (const surface of SURFACES) {
      expect(contrast(token('color-text'), token(surface)), surface).toBeGreaterThanOrEqual(4.5);
      expect(contrast(token('color-text-muted'), token(surface)), surface).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('error, warning and accent text reach 4.5:1 on the panels', () => {
    for (const surface of ['color-chrome', 'color-surface', 'color-surface-2']) {
      expect(contrast(token('color-danger'), token(surface)), surface).toBeGreaterThanOrEqual(4.5);
      expect(contrast(token('color-warning'), token(surface)), surface).toBeGreaterThanOrEqual(4.5);
      expect(contrast(token('color-accent'), token(surface)), surface).toBeGreaterThanOrEqual(4.5);
    }
    expect(contrast(token('color-warning'), token('color-warning-bg'))).toBeGreaterThanOrEqual(4.5);
  });

  it('button text on the accent reaches 4.5:1 in every button state', () => {
    for (const fill of ['color-accent', 'color-accent-hover', 'color-accent-active']) {
      expect(contrast(token('color-on-accent'), token(fill)), fill).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('control outlines, focus ring and layer colours reach 3:1 on every surface', () => {
    for (const surface of SURFACES) {
      expect(contrast(token('color-border-strong'), token(surface)), surface).toBeGreaterThanOrEqual(3);
      expect(contrast(token('color-focus'), token(surface)), surface).toBeGreaterThanOrEqual(3);
      for (const type of TYPES) {
        expect(contrast(TRACK_COLOURS[type], token(surface)), `${type} on ${surface}`).toBeGreaterThanOrEqual(3);
      }
    }
  });

  it('chip text on every layer colour reaches 4.5:1', () => {
    for (const type of TYPES) {
      expect(contrast(token('color-on-layer'), TRACK_COLOURS[type]), type).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('piano-roll notes stand out from the canvas background by 3:1', () => {
    for (const colour of [...Object.values(TRACK_COLOURS), CANVAS_COLOURS.noteSelected, CANVAS_COLOURS.playhead]) {
      expect(contrast(colour, CANVAS_COLOURS.background), colour).toBeGreaterThanOrEqual(3);
    }
  });
});
