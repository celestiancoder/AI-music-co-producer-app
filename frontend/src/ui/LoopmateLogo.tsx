// Loopmate brand: the logo mark (a loop with a waveform inside) and the product name.
// The same artwork is in public/favicon.svg. Colours come from the theme tokens.
export const BRAND_NAME = 'Loopmate';
export const BRAND_TAGLINE = 'Your AI co-producer';

/** The logo glyph alone. Decorative: the text next to it carries the name. */
export function LoopmateMark({ size = 28 }: { size?: number }) {
  return (
    <svg
      className="brand-mark"
      width={size}
      height={size}
      viewBox="0 0 32 32"
      aria-hidden="true"
      focusable="false"
    >
      <rect width="32" height="32" rx="9" fill="var(--color-accent)" />
      {/* the loop */}
      <rect x="5.5" y="9.5" width="21" height="13" rx="6.5" fill="none" stroke="var(--color-on-accent)" strokeWidth="2" />
      {/* the waveform */}
      <g stroke="var(--color-on-accent)" strokeWidth="2.2" strokeLinecap="round">
        <path d="M11 14.5v3" />
        <path d="M14.5 12.5v7" />
        <path d="M18 14v4" />
        <path d="M21.5 15.2v1.6" />
      </g>
    </svg>
  );
}

/** Mark and wordmark side by side. */
export function LoopmateLogo({ size = 28, showName = true }: { size?: number; showName?: boolean }) {
  return (
    <span className="brand-logo">
      <LoopmateMark size={size} />
      {showName && <span className="brand-name">{BRAND_NAME}</span>}
    </span>
  );
}
