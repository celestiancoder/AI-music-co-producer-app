// Task 10.2: shared playhead clock (Req 2.3, 16.2, 16.8). Fake rAF, fake time, fake engine.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPlayheadClock, DRIFT_PERSIST_MS } from './clock';

function setup(measureDriftMs?: (ticks: number, nowMs: number) => number) {
  let playing = false;
  let position = 0;
  let time = 0;
  const stateListeners = new Set<(p: boolean) => void>();
  const engine = {
    isPlaying: () => playing,
    getPositionTicks: vi.fn(() => position),
    onPlayStateChange: (l: (p: boolean) => void) => {
      stateListeners.add(l);
      return () => stateListeners.delete(l);
    },
  };
  let nextHandle = 1;
  const frames = new Map<number, (frameTime: number) => void>();
  const raf = vi.fn((cb: (frameTime: number) => void) => {
    const h = nextHandle++;
    frames.set(h, cb);
    return h;
  });
  const caf = vi.fn((h: number) => {
    frames.delete(h);
  });
  const clock = createPlayheadClock(engine, { raf, caf, now: () => time, measureDriftMs });
  return {
    clock,
    raf,
    caf,
    engine,
    pending: () => frames.size,
    setPlaying(p: boolean) {
      playing = p;
      stateListeners.forEach((l) => l(p));
    },
    setPosition: (p: number) => {
      position = p;
    },
    /** Advance time by ms and run the one pending frame. */
    frame(ms = 16) {
      time += ms;
      const [h, cb] = [...frames.entries()][0]!;
      frames.delete(h);
      cb(time);
    },
  };
}

describe('createPlayheadClock', () => {
  let t: ReturnType<typeof setup>;
  beforeEach(() => {
    t = setup();
  });

  it('runs a single rAF loop for many subscribers and feeds each the position (Req 16.2)', () => {
    const a = vi.fn();
    const b = vi.fn();
    t.clock.subscribe(a);
    t.clock.subscribe(b);
    t.setPlaying(true);
    expect(t.pending()).toBe(1);
    t.setPosition(240);
    t.frame();
    expect(t.pending()).toBe(1);
    expect(a).toHaveBeenLastCalledWith(240, true);
    expect(b).toHaveBeenLastCalledWith(240, true);
  });

  it('does not start a loop until playing, and starts at once when subscribing during playback', () => {
    t.clock.subscribe(vi.fn());
    expect(t.raf).not.toHaveBeenCalled();
    t.setPlaying(true);
    expect(t.raf).toHaveBeenCalledTimes(1);
    const late = setup();
    late.setPlaying(true);
    late.clock.subscribe(vi.fn());
    expect(late.pending()).toBe(1);
  });

  it('stops and cancels the loop on pause or stop, and sends one final position (Req 2.3)', () => {
    const cb = vi.fn();
    t.clock.subscribe(cb);
    t.setPlaying(true);
    t.setPosition(100);
    t.frame();
    t.setPlaying(false);
    expect(t.caf).toHaveBeenCalledTimes(1);
    expect(t.pending()).toBe(0);
    expect(cb).toHaveBeenLastCalledWith(100, false);
  });

  it('cancels the loop when the last subscriber leaves, and stops notifying an unsubscribed listener', () => {
    const a = vi.fn();
    const b = vi.fn();
    const offA = t.clock.subscribe(a);
    const offB = t.clock.subscribe(b);
    t.setPlaying(true);
    offA();
    t.frame();
    expect(a).not.toHaveBeenCalled();
    expect(b).toHaveBeenCalledTimes(1);
    offB();
    expect(t.pending()).toBe(0);
    expect(t.caf).toHaveBeenCalledTimes(1);
  });
});

describe('watchdog (Req 16.8)', () => {
  it('resyncs after drift above 50 ms lasts more than 500 ms, without stopping the Transport', () => {
    const t = setup(() => 80);
    const cb = vi.fn();
    t.clock.subscribe(cb);
    t.setPlaying(true);
    t.setPosition(10);
    t.frame(); // drift seen, timer starts
    t.engine.getPositionTicks.mockClear();
    for (let elapsed = 0; elapsed < DRIFT_PERSIST_MS; elapsed += 100) t.frame(100);
    expect(t.engine.getPositionTicks).toHaveBeenCalledTimes(DRIFT_PERSIST_MS / 100); // one read per frame, no resync yet
    t.engine.getPositionTicks.mockClear();
    t.frame(100); // 600 ms of drift
    expect(t.engine.getPositionTicks).toHaveBeenCalledTimes(2); // frame read + resync read
    expect(t.pending()).toBe(1); // loop still running
  });

  it('does not resync when drift clears before 500 ms', () => {
    let drift = 80;
    const t = setup(() => drift);
    t.clock.subscribe(vi.fn());
    t.setPlaying(true);
    t.frame();
    t.frame(400);
    drift = 10;
    t.frame(100);
    drift = 80;
    t.engine.getPositionTicks.mockClear();
    t.frame(400); // a fresh drift period of 0 ms, not 900
    expect(t.engine.getPositionTicks).toHaveBeenCalledTimes(1);
  });
});
