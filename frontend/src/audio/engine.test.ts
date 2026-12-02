import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DocState } from '../store/selectors';

const mocks = vi.hoisted(() => {
  const transport = {
    PPQ: 192,
    state: 'stopped' as 'stopped' | 'started' | 'paused',
    ticks: 0,
    loop: false,
    bpm: { value: 120 },
    setLoopPoints: vi.fn(),
    start: vi.fn(),
    pause: vi.fn(),
    stop: vi.fn(),
  };
  transport.start.mockImplementation(() => (transport.state = 'started'));
  transport.pause.mockImplementation(() => (transport.state = 'paused'));
  transport.stop.mockImplementation(() => (transport.state = 'stopped'));
  const context = { state: 'running', rawContext: { outputLatency: 0 } };
  return { transport, context, start: vi.fn() };
});

vi.mock('tone', () => ({
  start: mocks.start,
  getContext: () => mocks.context,
  getTransport: () => mocks.transport,
}));

import { AUDIO_START_FAILURE_MESSAGE, AUDIO_START_TIMEOUT_MS, createAudioEngine } from './engine';

const state = (bars = 4, enabled = true): DocState =>
  ({ doc: { settings: { loop: { bars, enabled } } } }) as unknown as DocState;

describe('audio engine core', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.transport.state = 'stopped';
    mocks.transport.ticks = 0;
    mocks.transport.loop = false;
    Object.values(mocks.transport).forEach((v) => typeof v === 'function' && 'mockClear' in v && v.mockClear());
    mocks.context.state = 'running';
    mocks.context.rawContext.outputLatency = 0;
    mocks.start.mockReset().mockResolvedValue(undefined);
  });
  afterEach(() => vi.useRealTimers());

  it('start() resumes the context, sets PPQ 480 and loop points from the Loop_Region', async () => {
    const e = createAudioEngine({ getState: () => state(2) });
    await expect(e.start()).resolves.toEqual({ ok: true });
    expect(mocks.transport.PPQ).toBe(480);
    expect(mocks.transport.setLoopPoints).toHaveBeenCalledWith(0, '3840i');
    expect(mocks.transport.loop).toBe(true);
  });

  it('start() fails after 3 s when the context never runs, leaving the Transport stopped', async () => {
    mocks.start.mockReturnValue(new Promise(() => {}));
    const e = createAudioEngine({ getState: () => state() });
    const p = e.start();
    await vi.advanceTimersByTimeAsync(AUDIO_START_TIMEOUT_MS);
    await expect(p).resolves.toEqual({ ok: false, reason: 'timeout', message: AUDIO_START_FAILURE_MESSAGE });
    e.play();
    expect(mocks.transport.start).not.toHaveBeenCalled();
  });

  it('start() reports a failure when the context is not running afterwards', async () => {
    mocks.context.state = 'suspended';
    const e = createAudioEngine({ getState: () => state() });
    const r = await e.start();
    expect(r.ok).toBe(false);
  });

  it('start() reports an error result instead of throwing', async () => {
    mocks.start.mockRejectedValue(new Error('blocked'));
    const e = createAudioEngine({ getState: () => state() });
    await expect(e.start()).resolves.toMatchObject({ ok: false, reason: 'error' });
  });

  it('play, pause keeps position, stop resets to loop start and notifies the scheduler hook', async () => {
    const onPlay = vi.fn();
    const onHalt = vi.fn();
    const e = createAudioEngine({ getState: () => state(), scheduler: { onPlay, onHalt } });
    await e.start();
    e.play();
    expect(onPlay).toHaveBeenCalledOnce();
    mocks.transport.ticks = 960;
    e.pause();
    expect(mocks.transport.ticks).toBe(960);
    expect(e.getPositionTicks()).toBe(960);
    e.stop();
    expect(mocks.transport.ticks).toBe(0);
    expect(onHalt).toHaveBeenCalledTimes(2);
  });

  it('getPositionTicks subtracts output latency while playing and wraps at the loop start', async () => {
    const e = createAudioEngine({ getState: () => state(1) });
    await e.start();
    e.play();
    mocks.context.rawContext.outputLatency = 0.5; // 480 ticks at 120 bpm
    mocks.transport.ticks = 1000;
    expect(e.getPositionTicks()).toBe(520);
    mocks.transport.ticks = 100;
    expect(e.getPositionTicks()).toBe(100 - 480 + 1920);
  });

  it('loop disabled turns the Transport loop off', async () => {
    const e = createAudioEngine({ getState: () => state(4, false) });
    await e.start();
    expect(mocks.transport.loop).toBe(false);
  });
});
