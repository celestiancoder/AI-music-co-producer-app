import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DocState } from '../store/selectors';
import { createDefaultDocument } from '../store/projectStore';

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
    clear: vi.fn(),
    getTicksAtTime: vi.fn(() => 0),
    scheduleRepeat: vi.fn<(cb: (time: number) => void) => number>(() => 1),
  };
  transport.start.mockImplementation(() => (transport.state = 'started'));
  const context = { state: 'running', rawContext: { outputLatency: 0 } };
  const destination = { name: 'destination' };
  const outputs = {
    bass: { connect: vi.fn() },
    chords: { connect: vi.fn() },
    melody: { connect: vi.fn() },
    lead: { connect: vi.fn() },
    drums: { connect: vi.fn() },
  };
  const voices = { outputs, triggerNote: vi.fn(), triggerDrum: vi.fn(), attackNote: vi.fn(), releaseNote: vi.fn() };
  return { transport, context, destination, voices };
});

vi.mock('tone', () => ({
  start: vi.fn().mockResolvedValue(undefined),
  now: () => 0,
  getContext: () => mocks.context,
  getTransport: () => mocks.transport,
  getDestination: () => mocks.destination,
}));
vi.mock('./voices', async (orig) => ({
  ...(await orig<typeof import('./voices')>()),
  createVoices: () => mocks.voices,
}));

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
  });

  it('throws if used before initAudioRuntime', () => {
    expect(() => getAudioRuntime()).toThrow(/initAudioRuntime/);
  });

  it('connects every voice output to the destination and returns one singleton', () => {
    initAudioRuntime(() => makeState(), subscribe);
    const rt = getAudioRuntime();
    expect(getAudioRuntime()).toBe(rt);
    for (const out of Object.values(mocks.voices.outputs)) {
      expect(out.connect).toHaveBeenCalledWith(mocks.destination);
    }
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
