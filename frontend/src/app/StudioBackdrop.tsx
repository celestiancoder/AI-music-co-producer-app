// A blurred BeatBars picture behind the studio panels. It only listens: it subscribes to the shared
// playhead clock, pulses on each beat, and fades in while the song plays and out when it stops.
// It never calls store actions or audio-engine actions and never makes a sound. The fade is a
// data attribute set on the element, so no React state changes per frame.
import { useEffect, useRef } from 'react';
import { getAudioRuntime } from '../audio/audioRuntime';
import { PPQ } from '../domain/ticks';
import { BeatBars, type BeatBarsHandle } from '../ui/BeatBars';
import './studioBackdrop.css';

/** Resting level while the song plays, between beats. */
const PLAYING_FLOOR = 0.2;
const BEATS_PER_BAR = 4;

export function StudioBackdrop() {
  const rootRef = useRef<HTMLDivElement>(null);
  const barsRef = useRef<BeatBarsHandle>(null);

  useEffect(() => {
    let unsubscribe: (() => void) | undefined;
    let lastBeat = -1;
    try {
      unsubscribe = getAudioRuntime().clock.subscribe((ticks, playing) => {
        const root = rootRef.current;
        const bars = barsRef.current;
        if (!root || !bars) return;
        root.dataset.playing = String(playing);
        bars.setFloor(playing ? PLAYING_FLOOR : 0);
        if (!playing) {
          lastBeat = -1;
          return;
        }
        const beat = Math.floor(ticks / PPQ);
        if (beat === lastBeat) return;
        lastBeat = beat;
        const downbeat = beat % BEATS_PER_BAR === 0;
        bars.pulse(downbeat ? 0.6 : 0.4, downbeat ? 3 : 1);
      });
    } catch {
      // The audio layer is not up, so the backdrop stays hidden.
    }
    return () => unsubscribe?.();
  }, []);

  return (
    <div ref={rootRef} className="studio-backdrop" data-playing="false" aria-hidden="true">
      <BeatBars ref={barsRef} className="studio-backdrop-bars" />
    </div>
  );
}
