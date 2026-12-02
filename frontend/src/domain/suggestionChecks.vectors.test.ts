// Parity of the client structural checks with the server validator on the shared vectors
// (Property 28 for shared vectors; Property 12 and 34 for validator agreement, Req 9.10).
// The server vectors use LLM units (16th steps). Here each response suggestion is converted to the
// client's tick pattern (steps * 120 ticks) and run through checkSuggestion. Only vectors with
// scope "both" are used, so every expected reason is client-checkable.
import { describe, expect, it } from 'vitest';
import { loadVectors } from '../test/vectors';
import { checkSuggestion } from './suggestionChecks';
import type { DrumLane, Layer, Suggestion } from './types';
import { stepTicks } from './ticks';

interface LlmSuggestion {
  layer: Layer;
  title: string;
  plainDescription: string;
  rationale: string;
  citedDecisionIds: string[];
  notes: Array<{ pitch: number; startStep: number; lengthSteps: number; velocity: number }> | null;
  drumSteps: Record<DrumLane, number[]> | null;
}
interface ValidatorInput {
  snapshot: { loopBars: number };
  response: { suggestions: LlmSuggestion[] };
}
type Expected = Array<{ index: number; accepted: boolean; reasons: string[] }>;

const toClient = (s: LlmSuggestion, i: number): Suggestion => ({
  id: `v${i}`,
  layer: s.layer,
  title: s.title,
  plainDescription: s.plainDescription,
  rationale: s.rationale,
  citedDecisionIds: s.citedDecisionIds,
  provider: 'rule_based',
  pattern: s.drumSteps
    ? { kind: 'drums', stepCount: 16, steps: s.drumSteps }
    : {
        kind: 'notes',
        notes: (s.notes ?? []).map((n) => ({
          pitch: n.pitch,
          startTick: n.startStep * stepTicks,
          durationTick: n.lengthSteps * stepTicks,
          velocity: n.velocity,
        })),
      },
});

const vectors = (loadVectors<ValidatorInput, Expected>('validator') as Array<
  ReturnType<typeof loadVectors<ValidatorInput, Expected>>[number] & { scope?: string }
>).filter((v) => v.scope === 'both');

describe('client checks match the shared validator vectors (scope both)', () => {
  it('has client-checkable vectors', () => {
    expect(vectors.length).toBeGreaterThan(20);
  });
  for (const v of vectors) {
    it(v.name, () => {
      v.input.response.suggestions.forEach((s, i) => {
        const reasons = checkSuggestion(toClient(s, i), v.input.snapshot.loopBars);
        const exp = v.expected.find((e) => e.index === i)!;
        expect(reasons).toEqual(exp.reasons);
        expect(reasons.length === 0).toBe(exp.accepted);
      });
    });
  }
});
