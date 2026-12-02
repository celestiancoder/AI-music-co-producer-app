// Req 3.9, 3.10: click preview starts at once, ends on release or after at most 1 s.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DocState } from '../store/selectors';

const mocks = vi.hoisted(() => {
  const transport = {
    PPQ: 480,
    state: 'stopped',
    ticks: 0,
    loop: false,
    bpm: { value: 120 },
    setLoopPoints: vi.fn(),
    start: vi.fn(),
  };
  const timers = new Map<number, { cb: () => void; seconds: number }>();
  let nextId = 1;
  const context = {
    state: 'running',
    rawContext: {},
    setTimeout: vi.fn((cb: () => void, seconds: number) => {
      timers.set(nextId, { cb, seconds });
      return nextId++;
    }),
    clearTimeout: vi.fn((id: number) => void timers.delete(id)),
  };
  return { transport, context, timers, start: vi.fn(), now: vi.fn(() => 5) };
});

vi.mock('tone', () => ({
  start: mocks.start,
  now: mocks.now,
  getContext: () => mocks.context,
  getTransport: () => mocks.transport,
}));

import { createAudioEngine } from './engine';

const state = { doc: { settings: { loop: { bars: 4, enabled: true } } } } as unknown as DocState;

const setup = async () => {
  const preview = { attackNote: vi.fn(), releaseNote: vi.fn() };
  const engine = createAudioEngine({ getState: () => state, preview });
  await engine.start();
  return { engine, preview };
};

beforeEach(() => {
  mocks.timers.clear();
  mocks.start.mockReset().mockResolvedValue(undefined);
  mocks.context.setTimeout.mockClear();
  mocks.transport.start.mockClear();
});

describe('previewNote', () => {
  it('starts a note at Tone.now() without starting the Transport', async () => {
    const { engine, preview } = await setup();
    engine.previewNote(64, 'melody');
    expect(preview.attackNote).toHaveBeenCalledWith('melody', 64, 5, 100);
    expect(mocks.transport.start).not.toHaveBeenCalled();
  });

  it('releaseNote on releasePreview, and cancels the auto-release', async () => {
    const { engine, preview } = await setup();
    engine.previewNote(64, 'melody');
    engine.releasePreview();
    expect(preview.releaseNote).toHaveBeenCalledWith('melody', 64, 5);
    expect(mocks.timers.size).toBe(0);
    engine.releasePreview();
    expect(preview.releaseNote).toHaveBeenCalledTimes(1);
  });

  it('auto-releases after the default 1 s and never later than 1 s', async () => {
    const { engine, preview } = await setup();
    engine.previewNote(40, 'bass');
    expect(mocks.context.setTimeout.mock.calls[0]![1]).toBe(1);
    [...mocks.timers.values()][0]!.cb();
    expect(preview.releaseNote).toHaveBeenCalledWith('bass', 40, 5);
    engine.previewNote(40, 'bass', 5000);
    expect(mocks.context.setTimeout.mock.calls[1]![1]).toBe(1);
    engine.releasePreview();
    engine.previewNote(40, 'bass', 300);
    expect(mocks.context.setTimeout.mock.calls[2]![1]).toBe(0.3);
  });

  it('a new preview ends the previous one; drums and a stopped context are ignored', async () => {
    const { engine, preview } = await setup();
    engine.previewNote(60, 'lead');
    engine.previewNote(62, 'lead');
    expect(preview.releaseNote).toHaveBeenCalledWith('lead', 60, 5);
    engine.previewNote(36, 'drums');
    expect(preview.attackNote).toHaveBeenCalledTimes(2);
    const notStarted = createAudioEngine({ getState: () => state, preview });
    notStarted.previewNote(60, 'lead');
    expect(preview.attackNote).toHaveBeenCalledTimes(2);
  });
});
