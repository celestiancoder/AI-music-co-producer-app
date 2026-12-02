import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DocState } from '../store/selectors';
import { createDefaultDocument } from '../store/projectStore';

const mocks = vi.hoisted(() => {
  const transport = {
    PPQ: 192,
    state: 'stopped' as 'stopped' | 'started' | 'paused',
    ticks: 0,
    loop: false,
    bpm: { value: 120, rampTo: vi.fn() },
    setLoopPoints: vi.fn(),
    start: vi.fn(),
    pause: vi.fn(),
    stop: vi.fn(),
    clear: vi.fn(),
    getTicksAtTime: vi.fn(() => 0),
    scheduleRepeat: vi.fn<(cb: (time: number) => void) => number>(() => 1),
  };
  transport.start.mockImplementation(() => (transport.state = 'started'));
  const context = { state: 'running', rawContext: { outputLatency: 0 } };
  const destination = { name: 'destination' };
  const voices = { triggerNote: vi.fn(), triggerDrum: vi.fn(), attackNote: vi.fn(), releaseNote: vi.fn() };
  const mixer = {
    voicesFor: vi.fn(() => voices),
    sync: vi.fn(),
    preview: voices,
    channelCount: vi.fn(() => 0),
    dispose: vi.fn(),
  };
  return { transport, context, destination, voices, mixer };
});

vi.mock('tone', () => ({
  start: vi.fn().mockResolvedValue(undefined),
  now: () => 0,
  getContext: () => mocks.context,
  getTransport: () => mocks.transport,
  getDestination: () => mocks.destination,
}));
vi.mock('./mixer', () => ({ createMixer: () => mocks.mixer }));

import { getAudioRuntime, initAudioRuntime, resetAudioRuntimeForTests } from './audioRuntime';

const makeState = (bars = 4, enabled = true): DocState => {
  const doc = createDefaultDocument();
  doc.settings.loop = { bars, enabled } as typeof doc.settings.loop;
  return { doc };
};

describe('audio runtime', () => {
  let listener: ((s: DocState, p: DocState) => void) | null;
  const subscribe = (l: (s: DocState, p: DocState) => void) => {
    listener = l;
    return () => {
      listener = null;
    };
  };

  beforeEach(() => {
    listener = null;
    resetAudioRuntimeForTests();
    mocks.transport.state = 'stopped';
    mocks.transport.setLoopPoints.mockClear();
    mocks.transport.scheduleRepeat.mockClear();
    mocks.voices.triggerNote.mockClear();
    mocks.voices.triggerDrum.mockClear();
    mocks.transport.stop.mockClear();
    mocks.transport.pause.mockClear();
    mocks.transport.bpm.rampTo.mockClear();
    mocks.mixer.sync.mockClear();
  });

  it('throws if used before initAudioRuntime', () => {
    expect(() => getAudioRuntime()).toThrow(/initAudioRuntime/);
  });

  it('returns one singleton and syncs the mixer once on creation', () => {
    initAudioRuntime(() => makeState(), subscribe);
    const rt = getAudioRuntime();
    expect(getAudioRuntime()).toBe(rt);
    expect(mocks.mixer.sync).toHaveBeenCalledTimes(1);
  });

  it('ramps the Transport BPM within 100 ms and never stops it (Req 1.3)', () => {
    initAudioRuntime(() => makeState(), subscribe);
    getAudioRuntime();
    const a = makeState();
    const b = makeState();
    b.doc.settings.bpm = 150;
    listener?.(b, a);
    expect(mocks.transport.bpm.rampTo).toHaveBeenCalledWith(150, 0.05);
    expect(mocks.transport.stop).not.toHaveBeenCalled();
    expect(mocks.transport.pause).not.toHaveBeenCalled();
    listener?.(b, b);
    expect(mocks.transport.bpm.rampTo).toHaveBeenCalledTimes(1);
  });

  it('syncs the mixer when tracks change (Req 5.9, 5.10)', () => {
    initAudioRuntime(() => makeState(), subscribe);
    getAudioRuntime();
    mocks.mixer.sync.mockClear();
    const a = makeState();
    listener?.(a, a);
    expect(mocks.mixer.sync).not.toHaveBeenCalled();
    const b = makeState();
    b.doc.tracks = [...b.doc.tracks];
    listener?.(b, a);
    expect(mocks.mixer.sync).toHaveBeenCalledWith(b);
  });

  it('syncs the loop only when the Loop_Region changed', () => {
    initAudioRuntime(() => makeState(2), subscribe);
    getAudioRuntime();
    listener?.(makeState(2), makeState(2));
    expect(mocks.transport.setLoopPoints).not.toHaveBeenCalled();
    listener?.(makeState(2), makeState(4));
    expect(mocks.transport.setLoopPoints).toHaveBeenCalledWith(0, '3840i');
  });

  it('playing an empty project runs silently without error (Req 5.13)', async () => {
    initAudioRuntime(() => makeState(), subscribe);
    const { engine } = getAudioRuntime();
    await expect(engine.start()).resolves.toEqual({ ok: true });
    expect(() => engine.play()).not.toThrow();
    const onStep = mocks.transport.scheduleRepeat.mock.calls[0]?.[0];
    expect(onStep).toBeTypeOf('function');
    expect(() => onStep?.(0)).not.toThrow();
    expect(mocks.voices.triggerNote).not.toHaveBeenCalled();
    expect(mocks.voices.triggerDrum).not.toHaveBeenCalled();
  });
});
