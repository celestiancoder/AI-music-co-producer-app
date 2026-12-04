// List of Suggestion_Cards. All AI text is rendered as React text nodes, never as HTML (Req 17.5).
import type { DecisionRecord, Suggestion } from '../../domain/types';
import { SuggestionCard } from './SuggestionCard';
import { resolveCitations } from './citations';

interface Props {
  suggestions: Suggestion[];
  selectedId: string | null;
  onAudition(s: Suggestion): void;
  onStopPreview(): void;
  onAccept(s: Suggestion): void;
  onReject(s: Suggestion): void;
  onRefine?: (s: Suggestion, instruction: string) => Promise<string | null>;
  /** The project's loaded decision records, used to resolve each card's citations. */
  decisions?: DecisionRecord[];
}

export function SuggestionList({ suggestions, selectedId, onRefine, decisions = [], ...handlers }: Props) {
  if (suggestions.length === 0) return null;
  return (
    <ul className="suggestion-list" aria-label="Suggestions">
      {suggestions.map((s) => (
        <li key={s.id} className="suggestion-item">
          <SuggestionCard suggestion={s} selected={s.id === selectedId} onRefine={onRefine}
            citations={resolveCitations(s.citedDecisionIds, decisions)}
            {...handlers}
          />
        </li>
      ))}
    </ul>
  );
}
