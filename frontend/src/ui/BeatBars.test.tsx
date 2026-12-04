import { act, cleanup, render } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BeatBars, type BeatBarsHandle } from './BeatBars';

function fakeContext() {
  return {
    clearRect: vi.fn(),
    fillRect: vi.fn(),
    beginPath: vi.fn(),
    rect: vi.fn(),
    fill: vi.fn(),
    setTransform: vi.fn(),
    createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
  };
}

let ctx: ReturnType<typeof fakeContext>;
let raf: ReturnType<typeof vi.fn>;
let caf: ReturnType<typeof vi.fn>;

function mockReducedMotion(reduce: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: reduce && query.includes('reduce'), media: query }));
}

beforeEach(() => {
  ctx = fakeContext();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    (() => ctx) as unknown as HTMLCanvasElement['getContext'],
  );
  raf = vi.fn(() => 1);
  caf = vi.fn();
  vi.stubGlobal('requestAnimationFrame', raf);
  vi.stubGlobal('cancelAnimationFrame', caf);
  mockReducedMotion(false);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('BeatBars', () => {
  it('renders a hidden canvas', () => {
    const { container } = render(<BeatBars />);
    const canvas = container.querySelector('canvas');
    expect(canvas).not.toBeNull();
    expect(canvas).toHaveAttribute('aria-hidden', 'true');
  });

  it('starts the loop with a resting level and stops it on unmount', () => {
    const { unmount } = render(<BeatBars floor={0.1} />);
    expect(raf).toHaveBeenCalledTimes(1);
    unmount();
    expect(caf).toHaveBeenCalledWith(1);
  });

  it('sleeps at floor 0 until a pulse wakes it', () => {
    const ref = createRef<BeatBarsHandle>();
    render(<BeatBars ref={ref} />);
    expect(raf).not.toHaveBeenCalled();
    act(() => ref.current?.pulse(0.5, 2));
    expect(raf).toHaveBeenCalledTimes(1);
  });

  it('stops asking for frames once everything has settled', () => {
    const ref = createRef<BeatBarsHandle>();
    render(<BeatBars ref={ref} />);
    act(() => ref.current?.pulse(0.5, 1));
    // Run frames 50 ms apart for 10 seconds of picture time. The loop must end by itself.
    let frames = 0;
    let now = 0;
    while (raf.mock.calls.length > frames && frames < 2000) {
      const cb = raf.mock.calls[frames]?.[0] as (t: number) => void;
      frames++;
      now += 50;
      act(() => cb(now));
    }
    expect(frames).toBeLessThan(2000);
    expect(raf.mock.calls.length).toBe(frames);
  });

  /** Pulse, run a few frames, and return the core-pass "up" bar heights of the last frame. */
  function pulseHeights(props: { heightScale?: number; centreCalm?: number }): number[] {
    cleanup();
    ctx = fakeContext();
    raf.mockClear();
    const ref = createRef<BeatBarsHandle>();
    render(<BeatBars ref={ref} {...props} />);
    act(() => ref.current?.pulse(1, 0));
    let before = 0;
    for (let i = 0; i < 20; i++) {
      const cb = raf.mock.calls[i]?.[0] as ((t: number) => void) | undefined;
      if (!cb) break;
      before = ctx.rect.mock.calls.length;
      act(() => cb((i + 1) * 16));
    }
    const rects = ctx.rect.mock.calls.slice(before) as number[][];
    const n = rects.length / 4; // glow up, glow down, core up, core down
    return rects.slice(2 * n, 3 * n).map((r) => r[3] ?? 0);
  }

  it('limits bar height with heightScale and calms the centre with centreCalm', () => {
    const full = pulseHeights({});
    const half = pulseHeights({ heightScale: 0.5 });
    expect(Math.max(...half)).toBeLessThanOrEqual(Math.max(...full) * 0.5 + 1e-6);
    const calm = pulseHeights({ centreCalm: 0.8 });
    const mid = calm[Math.floor(calm.length / 2)] ?? 0;
    const edge = calm[Math.floor(calm.length * 0.3)] ?? 0;
    expect(mid).toBeLessThan(edge);
  });

  it('draws one still frame and never animates under reduced motion', () => {
    mockReducedMotion(true);
    const ref = createRef<BeatBarsHandle>();
    render(<BeatBars ref={ref} floor={0.1} />);
    expect(ctx.fill).toHaveBeenCalled();
    act(() => ref.current?.pulse(1, 3));
    expect(raf).not.toHaveBeenCalled();
  });
});
