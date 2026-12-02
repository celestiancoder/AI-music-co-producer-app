// Req 8.4: Suggestion preview plays with the Tracks and never changes the Project.
// Feature: ai-music-co-producer, Property 35 (audio side): preview leaves the Project unchanged.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Suggestion } from '../domain/types';
import type { DocState } from '../store/selectors';

const mocks = vi.hoisted(() => {
  const transport = {
    PPQ: 480,
    state: 'stopped' as string,
    ticks: 0,
    loop: false,
    bpm: { value: 120 },
    setLoopPoints: vi.fn(),
    start: vi.fn(),
    stop: vi.fn(),
    pause: vi.fn(),
    scheduleRepeat: vi.fn(),
    clear: vi.fn(),
    getTicksAtTime: vi.fn(() => 0),
  };
  const context = { state: 'running', rawContext: {}, setTimeout: vi.fn(), clearTimeout: vi.fn() };
  return { transport, context, start: vi.fn(), now: vi.fn(() => 0) };
});

vi.mock('tone', () => ({
  start: mocks.start,
  now: mocks.now,
  getContext: () => mocks.context,
  getTransport: () => mocks.transport,
}));

import { createAudioEngine } from './engine';
import { createPreviewLayer } from './preview';

type Meta = { version: number };
const state = {
  meta: { version: 7 } as Meta,
  doc: {
    settings: { bpm: 120, loop: { bars: 1, enabled: true } },
    tracks: [{ id: 'bass1', type: 'bass', notes: [], mixer: { volume: 1, mute: true, solo: false } }],
  },
} as unknown as DocState & { meta: Meta };

const noteSuggestion: Suggestion = {
  id: 's1',
  layer: 'bass',
  pattern: {
    kind: 'notes',
    notes: [
      { pitch: 40, startTick: 0, durationTick: 240, velocity: 90 },
      { pitch: 43, startTick: 480, durationTick: 240, velocity: 80 },
    ],
  },
} as unknown as Suggestion;

const drumSuggestion: Suggestion = {
  id: 's2',
  layer: 'drums',
  pattern: { kind: 'drums', stepCount: 16, steps: { kick: [0, 8], snare: [4], closed_hat: [], open_hat: [] } },
} as unknown as Suggestion;

const voices = () => ({ triggerNote: vi.fn(), triggerDrum: vi.fn() });

/** Runs the callback registered by scheduleRepeat for the 16th at `tick`. */
const fire = (n: number, tick: number) => {
  const cb = mocks.transport.scheduleRepeat.mock.calls[n]![0] as (t: number) => void;
  mocks.transport.getTicksAtTime.mockReturnValue(tick);
  cb(10);
};

beforeEach(() => {
  mocks.transport.state = 'stopped';
  for (const k of ['start', 'stop', 'pause', 'scheduleRepeat', 'clear', 'setLoopPoints'] as const) {
    mocks.transport[k].mockReset();
  }
  let id = 0;
  mocks.transport.scheduleRepeat.mockImplementation(() => ++id);
  mocks.transport.start.mockImplementation(() => void (mocks.transport.state = 'started'));
  mocks.transport.stop.mockImplementation(() => void (mocks.transport.state = 'stopped'));
  mocks.transport.pause.mockImplementation(() => void (mocks.transport.state = 'paused'));
  mocks.start.mockReset().mockResolvedValue(undefined);
});

const setup = async () => {
  const v = voices();
  const layer = createPreviewLayer({ getState: () => state, voices: v });
  const scheduler = { onPlay: vi.fn(), onHalt: vi.fn() };
  const engine = createAudioEngine({ getState: () => state, scheduler, suggestionPreview: layer });
  await engine.start();
  return { v, layer, engine, scheduler };
};

describe('suggestion preview', () => {
  it('plays candidate notes through the scheduler window, even if the target Track is muted', async () => {
    const { v, engine } = await setup();
    engine.startPreview(noteSuggestion);
    fire(0, 0);
    expect(v.triggerNote).toHaveBeenCalledWith('bass', 40, 0.25, 10, 90);
    v.triggerNote.mockClear();
    fire(0, 480);
    expect(v.triggerNote).toHaveBeenCalledWith('bass', 43, 0.25, 10, 80);
    v.triggerNote.mockClear();
    fire(0, 120);
    expect(v.triggerNote).not.toHaveBeenCalled();
  });

  it('repeats a 16-step drum candidate across a 2-bar loop', async () => {
    const { v, engine } = await setup();
    engine.startPreview(drumSuggestion);
    fire(0, 0);
    expect(v.triggerDrum).toHaveBeenCalledWith('kick', 10, 100);
    // tick 1920 is bar 2 but the window start wraps by the 1-bar loop, so step 0 again
    v.triggerDrum.mockClear();
    fire(0, 4 * 120);
    expect(v.triggerDrum).toHaveBeenCalledWith('snare', 10, 100);
  });

  it('starts the Transport when stopped, and stopPreview stops it again', async () => {
    const { engine, scheduler } = await setup();
    engine.startPreview(noteSuggestion);
    expect(mocks.transport.start).toHaveBeenCalledTimes(1);
    expect(scheduler.onPlay).toHaveBeenCalled();
    engine.stopPreview();
    expect(mocks.transport.stop).toHaveBeenCalledTimes(1);
    expect(mocks.transport.clear).toHaveBeenCalled();
  });

  it('stopPreview does not stop a Transport the user started', async () => {
    const { engine } = await setup();
    engine.play();
    engine.startPreview(noteSuggestion);
    expect(mocks.transport.scheduleRepeat).toHaveBeenCalledTimes(1);
    engine.stopPreview();
    expect(mocks.transport.stop).not.toHaveBeenCalled();
    expect(mocks.transport.clear).toHaveBeenCalledWith(1);
  });

  it('replacing a preview unschedules the previous one', async () => {
    const { v, engine } = await setup();
    engine.startPreview(noteSuggestion);
    engine.startPreview(drumSuggestion);
    expect(mocks.transport.clear).toHaveBeenCalledWith(1);
    expect(mocks.transport.scheduleRepeat).toHaveBeenCalledTimes(2);
    fire(1, 0);
    expect(v.triggerDrum).toHaveBeenCalled();
    expect(v.triggerNote).not.toHaveBeenCalled();
    expect(mocks.transport.stop).not.toHaveBeenCalled();
  });

  it('keeps the candidate across pause and plays it again on resume', async () => {
    const { engine } = await setup();
    engine.startPreview(noteSuggestion);
    engine.pause();
    expect(mocks.transport.clear).toHaveBeenCalledWith(1);
    engine.play();
    expect(mocks.transport.scheduleRepeat).toHaveBeenCalledTimes(2);
  });

  it('does not change the Project version on start or stop', async () => {
    const { engine } = await setup();
    const before = state.meta.version;
    const docBefore = JSON.stringify(state.doc);
    engine.startPreview(noteSuggestion);
    engine.startPreview(drumSuggestion);
    engine.stopPreview();
    expect(state.meta.version).toBe(before);
    expect(JSON.stringify(state.doc)).toBe(docBefore);
  });

  it('does nothing before the audio has started', () => {
    const layer = createPreviewLayer({ getState: () => state, voices: voices() });
    const engine = createAudioEngine({ getState: () => state, suggestionPreview: layer });
    engine.startPreview(noteSuggestion);
    expect(mocks.transport.start).not.toHaveBeenCalled();
    expect(layer.isActive()).toBe(false);
  });
});
