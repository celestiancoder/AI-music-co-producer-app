// Shared feedback pieces for anything that waits on the network: a spinner, a live status line
// and placeholder rows. Styles live in theme.css. The spinner stops under prefers-reduced-motion.
import type { ReactNode } from 'react';

/** Small rotating ring. Decorative only: the text next to it carries the meaning. */
export function Spinner() {
  return <span className="spinner" aria-hidden="true" />;
}

interface LoadingStatusProps {
  children: ReactNode;
  className?: string;
}

/** A polite live status line with a spinner, for example "Loading your projects...". */
export function LoadingStatus({ children, className }: LoadingStatusProps) {
  return (
    <p role="status" aria-live="polite" className={className ? `loading-status ${className}` : 'loading-status'}>
      <Spinner />
      <span>{children}</span>
    </p>
  );
}

/** Grey placeholder rows shown while a list loads. Hidden from screen readers (the status says it). */
export function SkeletonRows({ count = 3 }: { count?: number }) {
  return (
    <div className="skeleton-rows" aria-hidden="true">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="skeleton-row" />
      ))}
    </div>
  );
}
