// Reveal an element once, the first time it scrolls into view. The hook only returns a class name;
// CSS does the motion. Content stays visible when there is no IntersectionObserver, when the user
// prefers reduced motion, and before the effect runs (so without JS nothing is hidden).
// Optional `gate`: the element stays hidden until the gate is true (e.g. its section heading has
// revealed), even if it is already on screen. `revealed` reports whether it is currently shown.
import { useLayoutEffect, useRef, useState } from 'react';

type RevealState = 'visible' | 'armed' | 'inView';

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export interface RevealOptions {
  /** Hold the reveal until this is true. Defaults to true. */
  gate?: boolean;
  /** Extra delay (ms) applied when the element was already in view before the gate opened. */
  staggerMs?: number;
}

export function useRevealOnScroll<T extends Element>(
  options: RevealOptions = {},
): { ref: React.RefObject<T | null>; className: string; revealed: boolean; style?: React.CSSProperties } {
  const { gate = true, staggerMs = 0 } = options;
  const ref = useRef<T | null>(null);
  const [state, setState] = useState<RevealState>('visible');
  const [early, setEarly] = useState(false);
  const gateRef = useRef(gate);

  useLayoutEffect(() => {
    gateRef.current = gate;
  }, [gate]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined' || prefersReducedMotion()) return;
    setState('armed');
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setEarly(!gateRef.current);
          setState('inView');
          observer.disconnect();
        }
      },
      { threshold: 0.15 },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  if (state === 'visible') return { ref, className: '', revealed: true };
  const revealed = state === 'inView' && gate;
  const style = revealed && early && staggerMs > 0 ? ({ '--reveal-stagger': `${staggerMs}ms` } as React.CSSProperties) : undefined;
  return { ref, className: revealed ? 'reveal is-revealed' : 'reveal', revealed, style };
}
