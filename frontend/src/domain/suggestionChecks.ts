// Client-side structural checks for a Suggestion (Req 9.10). A second line of defence:
// the server Suggestion_Validator is authoritative. Pure, imports only the domain.
import type { Suggestion } from './types';
import { barTicks } from './ticks';

export const TITLE_MAX_WORDS = 8;
export const DESCRIPTION_MAX_WORDS = 20;

const FORBIDDEN = /\b(midi|tick)\b/i;

/** Same as Python `len(s.split())`: whitespace-separated words. */
export function wordCount(text: string): number {
  const t = text.trim();
  return t === '' ? 0 : t.split(/\s+/).length;
}

/**
 * Returns the reason codes a Suggestion fails, in the server's fixed order, without duplicates.
 * Empty array means it passes. Codes match the server: pitch_range, velocity_range,
 * start_negative, duration_not_positive, outside_loop, title_length,
 * plain_description_length, forbidden_term.
 */
export function checkSuggestion(s: Suggestion, loopBars: number): string[] {
  const found = new Set<string>();
  const loopEnd = loopBars * barTicks;
  const p = s.pattern;

  if (p.kind === 'notes') {
    for (const n of p.notes) {
      if (!Number.isInteger(n.pitch) || n.pitch < 0 || n.pitch > 127) found.add('pitch_range');
      if (!Number.isInteger(n.velocity) || n.velocity < 1 || n.velocity > 127) found.add('velocity_range');
      if (n.startTick < 0) found.add('start_negative');
      if (n.durationTick < 1) found.add('duration_not_positive');
      if (n.startTick >= loopEnd || n.startTick + n.durationTick > loopEnd) found.add('outside_loop');
    }
  } else {
    for (const steps of Object.values(p.steps)) {
      if (steps.some((i) => !Number.isInteger(i) || i < 0 || i >= p.stepCount)) found.add('outside_loop');
    }
  }

  const titleWords = wordCount(s.title);
  if (titleWords < 1 || titleWords > TITLE_MAX_WORDS) found.add('title_length');
  const descWords = wordCount(s.plainDescription);
  if (descWords < 1 || descWords > DESCRIPTION_MAX_WORDS) found.add('plain_description_length');
  if (FORBIDDEN.test(s.title) || FORBIDDEN.test(s.plainDescription)) found.add('forbidden_term');

  const order = [
    'pitch_range',
    'velocity_range',
    'start_negative',
    'duration_not_positive',
    'outside_loop',
    'title_length',
    'plain_description_length',
    'forbidden_term',
  ];
  return order.filter((r) => found.has(r));
}
