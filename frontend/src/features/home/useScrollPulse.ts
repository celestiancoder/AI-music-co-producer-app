// Turns scrolling into pulses for a BeatBars visual. Each scroll (up or down) adds energy in
// proportion to the scroll speed and sometimes starts a new spike cluster. Work is throttled to
// one step per animation frame, and the scroll listener is passive. No React state is used.
import { useEffect, type RefObject } from 'react';
import type { BeatBarsHandle } from '../../ui/BeatBars';

/** The shell's scrolling container. The page itself does not scroll. */
const SCROLLER_SELECTOR = '.shell-content';
/** Fewest milliseconds between two new spike clusters. */
const SPIKE_GAP_MS = 90;

export function useScrollPulse(rootRef: RefObject<HTMLElement | null>, barsRef: RefObject<BeatBarsHandle | null>): void {
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const scroller = root.closest<HTMLElement>(SCROLLER_SELECTOR);
    const target: HTMLElement | Window = scroller ?? window;
    const position = () => (scroller ? scroller.scrollTop : window.scrollY);

    let last = position();
    let travelled = 0;
    let frame: number | null = null;
    let lastFrameAt = performance.now();
    let lastSpikeAt = 0;

    const flush = (now: number) => {
      frame = null;
      const elapsed = Math.max(16, now - lastFrameAt);
      lastFrameAt = now;
      const speed = travelled / elapsed; // pixels per millisecond
      travelled = 0;
      if (speed <= 0) return;
      const amount = Math.min(0.6, Math.max(0.04, speed * 0.15));
      let spikes = 0;
      if (now - lastSpikeAt >= SPIKE_GAP_MS) {
        spikes = Math.min(3, Math.max(1, Math.round(speed * 1.2)));
        lastSpikeAt = now;
      }
      barsRef.current?.pulse(amount, spikes);
    };

    const onScroll = () => {
      const now = position();
      travelled += Math.abs(now - last);
      last = now;
      if (frame === null) frame = requestAnimationFrame(flush);
    };

    target.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      target.removeEventListener('scroll', onScroll);
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [rootRef, barsRef]);
}
