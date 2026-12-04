// A vertical timeline: a thin centre line, one dot per item, items alternating left and right.
// The section heading reveals first; each item then slides in from its side once it is on screen
// and the heading has shown.
import type { ReactNode } from 'react';
import { useRevealOnScroll } from '../../ui/useRevealOnScroll';

export interface TimelineEntry {
  title: string;
  text: string;
  icon?: ReactNode;
  /** Layer name; colours the node dot via the theme's data-layer lookup. */
  layer?: string;
  /** Step number shown in the accent colour. */
  number?: number;
}

const STAGGER_MS = 120;

function TimelineItem({
  entry,
  side,
  index,
  headingShown,
}: {
  entry: TimelineEntry;
  side: 'left' | 'right';
  index: number;
  headingShown: boolean;
}) {
  const { ref, className, style, revealed } = useRevealOnScroll<HTMLLIElement>({ gate: headingShown, staggerMs: index * STAGGER_MS });
  // tl-lit: the node and text glow. Also set when reveal is not armed (reduced motion, no observer).
  const lit = revealed ? ' tl-lit' : '';
  return (
    <li ref={ref} className={`tl-item tl-${side} ${className}${lit}`.trim()} data-layer={entry.layer}>
      <span className="tl-node" aria-hidden="true" />
      <div className="tl-body" style={style}>
        {entry.icon ? <span className="tl-art">{entry.icon}</span> : null}
        <h3>
          {entry.number !== undefined ? <span className="tl-num">{entry.number}.</span> : null}
          {entry.number !== undefined ? ' ' : ''}
          {entry.title}
        </h3>
        <p>{entry.text}</p>
      </div>
    </li>
  );
}

export function TimelineSection({
  id,
  eyebrow,
  title,
  entries,
}: {
  id: string;
  eyebrow: string;
  title: string;
  entries: readonly TimelineEntry[];
}) {
  const { ref, className, revealed } = useRevealOnScroll<HTMLDivElement>();
  return (
    <section className="home-section" aria-labelledby={id}>
      <div ref={ref} className={`section-head ${className}`.trim()}>
        <p className="section-eyebrow">{eyebrow}</p>
        <h2 id={id} className="section-title">
          {title}
        </h2>
      </div>
      <ol className="tl" aria-label={title}>
        {entries.map((entry, i) => (
          <TimelineItem key={entry.title} entry={entry} side={i % 2 === 0 ? 'left' : 'right'} index={i} headingShown={revealed} />
        ))}
      </ol>
    </section>
  );
}
