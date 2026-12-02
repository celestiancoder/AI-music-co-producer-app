// Simple list of suggestions. Task 29.3 replaces the row with the rich SuggestionCard.
// All AI text is rendered as React text nodes, never as HTML (Req 17.5).
import type { Suggestion } from '../../domain/types';

interface Props {
  suggestions: Suggestion[];
  selectedId: string | null;
  onAudition(s: Suggestion): void;
  onStopPreview(): void;
  onAccept(s: Suggestion): void;
  onReject(s: Suggestion): void;
}

export function SuggestionList({ suggestions, selectedId, onAudition, onStopPreview, onAccept, onReject }: Props) {
  if (suggestions.length === 0) return null;
  return (
    <ul className="suggestion-list" aria-label="Suggestions">
      {suggestions.map((s) => {
        const playing = s.id === selectedId;
        return (
          <li key={s.id} className="suggestion-item" data-selected={playing || undefined}>
            <h3>{s.title}</h3>
            <p>{s.plainDescription}</p>
            <p className="suggestion-rationale">{s.rationale}</p>
            <div className="suggestion-actions">
              {playing ? (
                <button type="button" onClick={onStopPreview}>
                  Stop preview
                </button>
              ) : (
                <button type="button" onClick={() => onAudition(s)}>
                  Play
                </button>
              )}
              <button type="button" onClick={() => onAccept(s)}>
                Accept
              </button>
              <button type="button" onClick={() => onReject(s)}>
                Reject
              </button>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
