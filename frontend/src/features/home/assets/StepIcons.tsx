// Small illustrations for the "How it works" steps. Pure SVG, decorative, drawn with the theme colours.
const base = {
  className: 'step-icon',
  width: 28,
  height: 28,
  viewBox: '0 0 28 28',
  'aria-hidden': true,
  focusable: false,
} as const;

/** Step 1: a small step grid. */
export function BeatIcon() {
  const cells = [0, 1, 2, 3].flatMap((row) => [0, 1, 2, 3].map((col) => ({ row, col })));
  const on = new Set(['0-0', '0-2', '1-1', '2-3', '3-0', '3-2']);
  return (
    <svg {...base}>
      {cells.map(({ row, col }) => (
        <rect
          key={`${row}-${col}`}
          x={3 + col * 6}
          y={3 + row * 6}
          width="4.5"
          height="4.5"
          rx="1.2"
          fill={on.has(`${row}-${col}`) ? 'var(--layer-drums)' : 'var(--color-thumb-cell)'}
        />
      ))}
    </svg>
  );
}

/** Step 2: a spark, for the co-producer's idea. */
export function AskIcon() {
  return (
    <svg {...base}>
      <path d="M14 3l2.2 6.3L22.5 11.5l-6.3 2.2L14 20l-2.2-6.3L5.5 11.5l6.3-2.2z" fill="var(--layer-chords)" />
      <path d="M22 18l.9 2.6L25.5 21.5l-2.6.9L22 25l-.9-2.6-2.6-.9 2.6-.9z" fill="var(--layer-lead)" />
    </svg>
  );
}

/** Step 3: a play triangle in a ring. */
export function PreviewIcon() {
  return (
    <svg {...base}>
      <circle cx="14" cy="14" r="10" fill="none" stroke="var(--layer-melody)" strokeWidth="2" />
      <path d="M11.5 9.5v9l7.5-4.5z" fill="var(--layer-melody)" />
    </svg>
  );
}

/** Step 4: two sliders. */
export function RefineIcon() {
  return (
    <svg {...base}>
      <g stroke="var(--layer-bass)" strokeWidth="2" strokeLinecap="round">
        <path d="M5 9h18M5 19h18" />
      </g>
      <circle cx="10" cy="9" r="3" fill="var(--layer-bass)" />
      <circle cx="18" cy="19" r="3" fill="var(--layer-bass)" />
    </svg>
  );
}
