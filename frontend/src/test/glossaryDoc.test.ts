// Task 39.4 (Req 18.5): docs/glossary.md must define every term from the requirements
// glossary and the design's audio word list, so the doc cannot drift from the spec.
import { describe, expect, it } from 'vitest';

const raw = (path: Record<string, unknown>): string => Object.values(path)[0] as string;

const glossaryDoc = raw(
  import.meta.glob('../../../docs/glossary.md', { eager: true, query: '?raw', import: 'default' }),
);
const requirementsDoc = raw(
  import.meta.glob('../../../.kiro/specs/ai-music-co-producer/requirements.md', {
    eager: true,
    query: '?raw',
    import: 'default',
  }),
);
const designDoc = raw(
  import.meta.glob('../../../.kiro/specs/ai-music-co-producer/design.md', {
    eager: true,
    query: '?raw',
    import: 'default',
  }),
);

/** Bold terms ("- **Term**:") inside the part of `text` that follows `start` (up to `end`). */
function boldTerms(text: string, start: RegExp, end: RegExp): string[] {
  const from = text.search(start);
  expect(from, `section ${start} not found`).toBeGreaterThanOrEqual(0);
  const rest = text.slice(from + 1);
  const stop = rest.search(end);
  const section = stop >= 0 ? rest.slice(0, stop) : rest;
  return [...section.matchAll(/^\s*- \*\*([^*]+)\*\*:/gm)].map((m) => m[1] ?? '');
}

describe('docs/glossary.md covers the spec glossaries', () => {
  const requirementsTerms = boldTerms(requirementsDoc, /^## Glossary/m, /^## /m);
  const designTerms = boldTerms(designDoc, /^- Audio words are explained/m, /^### /m);

  it('finds the expected terms in the spec', () => {
    expect(requirementsTerms.length).toBeGreaterThan(50);
    expect(designTerms).toEqual(['Tick', 'Transport', 'Lookahead scheduling', 'Pitch class', 'Diatonic']);
  });

  it.each([...new Set([...requirementsTerms, ...designTerms])])('defines %s', (term) => {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    expect(glossaryDoc).toMatch(new RegExp(`^- \\*\\*${escaped}\\*\\*:`, 'm'));
  });
});
