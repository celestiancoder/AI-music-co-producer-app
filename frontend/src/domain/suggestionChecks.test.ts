// Unit tests for the client structural checks (Req 9.10; Property 12).
import { describe, expect, it } from 'vitest';
import { checkSuggestion, wordCount } from './suggestionChecks';
import type { Suggestion } from './types';

const base: Suggestion = {
  id: 's1',
  layer: 'bass',
  title: 'Steady root bass',
  plainDescription: 'A low note on each beat.',
  rationale: 'because',
  citedDecisionIds: [],
  pattern: { kind: 'notes', notes: [{ pitch: 36, startTick: 0, durationTick: 480, velocity: 90 }] },
  provider: 'rule_based',
};
const withNote = (n: Partial<{ pitch: number; startTick: number; durationTick: number; velocity: number }>): Suggestion => ({
  ...base,
  pattern: { kind: 'notes', notes: [{ pitch: 36, startTick: 0, durationTick: 480, velocity: 90, ...n }] },
});

describe('checkSuggestion', () => {
  it('accepts a valid suggestion', () => {
    expect(checkSuggestion(base, 4)).toEqual([]);
  });
  it('flags each note rule', () => {
    expect(checkSuggestion(withNote({ pitch: 128 }), 4)).toEqual(['pitch_range']);
    expect(checkSuggestion(withNote({ velocity: 0 }), 4)).toEqual(['velocity_range']);
    expect(checkSuggestion(withNote({ startTick: -1 }), 4)).toEqual(['start_negative']);
    expect(checkSuggestion(withNote({ durationTick: 0 }), 4)).toEqual(['duration_not_positive']);
    expect(checkSuggestion(withNote({ startTick: 7680 - 120, durationTick: 240 }), 4)).toEqual(['outside_loop']);
    expect(checkSuggestion(withNote({ startTick: 7680 - 120, durationTick: 120 }), 4)).toEqual([]);
  });
  it('flags drum steps outside the pattern', () => {
    const drums: Suggestion = {
      ...base,
      layer: 'drums',
      pattern: { kind: 'drums', stepCount: 16, steps: { kick: [16], snare: [], closed_hat: [], open_hat: [] } },
    };
    expect(checkSuggestion(drums, 4)).toEqual(['outside_loop']);
  });
  it('checks title and description words and forbidden terms', () => {
    expect(checkSuggestion({ ...base, title: '' }, 4)).toEqual(['title_length']);
    expect(checkSuggestion({ ...base, title: 'a b c d e f g h i' }, 4)).toEqual(['title_length']);
    expect(checkSuggestion({ ...base, plainDescription: '   ' }, 4)).toEqual(['plain_description_length']);
    expect(checkSuggestion({ ...base, title: 'Some MIDI notes' }, 4)).toEqual(['forbidden_term']);
    expect(checkSuggestion({ ...base, plainDescription: 'a tick here' }, 4)).toEqual(['forbidden_term']);
    expect(checkSuggestion({ ...base, title: 'Ticket to midiocre' }, 4)).toEqual([]);
  });
  it('counts words like Python split()', () => {
    expect(wordCount('  a   b\tc\n')).toBe(3);
    expect(wordCount('')).toBe(0);
  });
});
