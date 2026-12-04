// Citations on a Suggestion_Card (Req 11.7). Built only from stored DecisionRecords, never from AI text.
import type { DecisionRecord } from '../../domain/types';
import { OUTCOME_WORDS, featureWords } from './decisionWords';

/** The stored records a suggestion cites. Ids that are not loaded are ignored; repeats are shown once. */
export function resolveCitations(citedIds: readonly string[], records: readonly DecisionRecord[]): DecisionRecord[] {
  const byId = new Map(records.map((r) => [r.id, r]));
  const seen = new Set<string>();
  const out: DecisionRecord[] = [];
  for (const id of citedIds) {
    const r = byId.get(id);
    if (r && !seen.has(id)) {
      seen.add(id);
      out.push(r);
    }
  }
  return out;
}

function when(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
}

/** One plain-language line, e.g. "Based on your choice on 3 Mar, 14:05: you rejected a bass idea (busy)". */
export function citationLine(r: DecisionRecord): string {
  const outcome = OUTCOME_WORDS[r.outcome];
  const words = featureWords(r.features);
  const detail = words.length > 0 ? ` (${words.join(', ')})` : '';
  return `Based on your choice on ${when(r.createdAt)}: ${outcome.charAt(0).toLowerCase()}${outcome.slice(1)} a ${r.layer} idea${detail}`;
}
