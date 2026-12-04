// Suggestion_Card: one suggestion with everything visible at once (Req 8.15 to 8.17, 8.22, 8.23, 15.6, 15.11).
// All AI text is rendered as React text nodes, never as HTML (Req 17.5).
// Citations come from stored DecisionRecords passed in as props, never from AI text (Req 11.7).
import { useId } from 'react';
import type { DecisionRecord, Suggestion } from '../../domain/types';
import { resolveTargetTrack } from '../../store/selectors';
import { useProjectStore } from '../../store/projectStore';
import { PatternThumbnail } from './PatternThumbnail';
import { citationLine } from './citations';

export interface SuggestionCardProps {
  suggestion: Suggestion;
  selected: boolean;
  onAudition(s: Suggestion): void;
  onStopPreview(): void;
  onAccept(s: Suggestion): void;
  onReject(s: Suggestion): void;
  /** Stored records this suggestion cites, already resolved. */
  citations?: DecisionRecord[];
  /** Wired in task 35.3. Until then the Refine button is disabled. */
  onRefine?: (s: Suggestion) => void;
}

export function SuggestionCard({
  suggestion: s,
  selected,
  onAudition,
  onStopPreview,
  onAccept,
  onReject,
  onRefine,
  citations = [],
}: SuggestionCardProps) {
  const headingId = useId();
  const loopBars = useProjectStore((st) => st.doc.settings.loop.bars);
  const target = useProjectStore((st) => resolveTargetTrack(st.doc, s.layer));
  const refineReady = onRefine !== undefined;

  return (
    <article className="suggestion-card" aria-labelledby={headingId} data-selected={selected || undefined}>
      <h3 id={headingId} className="suggestion-title">
        {s.title}
      </h3>
      <p className="suggestion-description">{s.plainDescription}</p>
      <PatternThumbnail pattern={s.pattern} layer={s.layer} loopBars={loopBars} />
      <p className="suggestion-rationale">{s.rationale}</p>
      {citations.length > 0 && (
        <ul className="suggestion-citations" aria-label="Based on your past choices">
          {citations.map((r) => (
            <li key={r.id}>{citationLine(r)}</li>
          ))}
        </ul>
      )}
      <p className="suggestion-target">
        {target ? `Will be added to: ${target.name}` : `No ${s.layer} track yet`}
      </p>
      <div className="suggestion-actions">
        {selected ? (
          <button type="button" aria-label={`Stop ${s.title}`} onClick={onStopPreview}>
            Stop
          </button>
        ) : (
          <button type="button" aria-label={`Play ${s.title}`} onClick={() => onAudition(s)}>
            Play
          </button>
        )}
        <button type="button" onClick={() => onAccept(s)}>
          Accept
        </button>
        <button type="button" onClick={() => onReject(s)}>
          Reject
        </button>
        <button
          type="button"
          disabled={!refineReady}
          title={refineReady ? undefined : 'Coming soon'}
          onClick={() => onRefine?.(s)}
        >
          Refine{refineReady ? '' : ' (Coming soon)'}
        </button>
      </div>
    </article>
  );
}
