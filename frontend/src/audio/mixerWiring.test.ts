// Task 10.5: mixer and BPM wiring, end to end (Req 1.3, 5.9, 5.10).
// Design testing strategy: "BPM change callback calls rampTo (mocked Tone); mute/solo wiring".
// The audible-Track rule itself is Property 5 (store/properties.test.ts); here we check that the
// real store actions reach the Tone side through the real runtime -> mixer path.
//
// Unlike mixer.test.ts and audioRuntime.test.ts (which feed hand-built states), these tests change
// the Project only through named store actions and the store's own subscribe, exactly as App.tsx
// wires it. Only Tone.js and the synth voices are mocked, so no real audio is made.
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { TrackType } from '../domain/types';
import { newProject, setBpm, setKey, setMute, setSolo, setVolume } from '../store/actions';
import { getState, subscribe } from '../store/projectStore';

const h = vi.hoisted(() => {
  interface FakeChannel {
    mute: boolean;
    volume: { value: number; rampTo: Mock<(db: number, seconds: number) => void> };
    connect: Mock;
    dispose: Mock;
  }
  const channels: FakeChannel[] = [];
  class Channel implements FakeChannel {
    mute = false;
    volume: FakeChannel['volume'];
    connect = vi.fn();
    dispose = vi.fn();
    constructor(opts: { volume: number }) {
      const volume: FakeChannel['volume'] = {
        value: opts.volume,
        rampTo: vi.fn<(db: number, seconds: number) => void>((db) => {
          volume.value = db; // the ramp's target becomes the applied value
        }),
      };
      this.volume = volume;
      channels.push(this);
    }
  }
  class Limiter {
    connect = vi.fn();
    dispose = vi.fn();
  }
  const transport = {
    PPQ: 192,
    state: 'stopped' as 'stopped' | 'started' | 'paused',
    ticks: 0,
    loop: false,
    bpm: { value: 0, rampTo: vi.fn<(bpm: number, seconds: number) => void>() },
    setLoopPoints: vi.fn(),
    start: vi.fn(),
    pause: vi.fn(),
    stop: vi.fn(),
    clear: vi.fn(),
    getTicksAtTime: vi.fn(() => 0),
    scheduleRepeat: vi.fn(() => 1),
  };
  const context = { state: 'running', rawContext: { outputLatency: 0 }, setTimeout: vi.fn(), clearTimeout: vi.fn() };
  return { channels, Channel, Limiter, transport, context, start: vi.fn() };
});

vi.mock('tone', () => ({
  Channel: h.Channel,
  Limiter: h.Limiter,
  getDestination: () => ({ name: 'destination' }),
  gainToDb: (g: number) => 20 * Math.log10(g),
  getTransport: () => h.transport,
  getContext: () => h.context,
  start: h.start,
  now: () => 0,
}));
vi.mock('./voices', () => ({
  createVoices: () => ({
    outputs: {},
    triggerNote: vi.fn(),
    triggerDrum: vi.fn(),
    attackNote: vi.fn(),
    releaseNote: vi.fn(),
    disposeAll: vi.fn(),
  }),
}));

import { getAudioRuntime, initAudioRuntime, resetAudioRuntimeForTests } from './audioRuntime';

const MAX_BPM_RAMP_SECONDS = 0.1; // Req 1.3: within 100 ms
const toDb = (g: number) => 20 * Math.log10(g);

const trackId = (type: TrackType) => getState().doc.tracks.find((t) => t.type === type)!.id;
/** Channels are created in Track list order on the first sync (drums, bass, chords, melody). */
const channelOf = (type: TrackType) => h.channels[getState().doc.tracks.findIndex((t) => t.type === type)]!;
const channelMutes = () => h.channels.map((c) => c.mute);
const rampCount = () => h.channels.reduce((n, c) => n + c.volume.rampTo.mock.calls.length, 0);

async function startPlaying() {
  const { engine } = getAudioRuntime();
  await expect(engine.start()).resolves.toEqual({ ok: true });
  engine.play();
  expect(h.transport.state).toBe('started');
}

describe('mixer and BPM wiring through store actions (Req 1.3, 5.9, 5.10)', () => {
  beforeEach(() => {
    resetAudioRuntimeForTests();
    expect(newProject().ok).toBe(true);
    h.channels.length = 0;
    h.transport.state = 'stopped';
    h.transport.ticks = 0;
    h.transport.bpm.value = 0;
    for (const fn of [
      h.transport.bpm.rampTo,
      h.transport.setLoopPoints,
      h.transport.start,
      h.transport.pause,
      h.transport.stop,
      h.transport.clear,
      h.transport.scheduleRepeat,
    ]) {
      fn.mockClear();
    }
    h.transport.start.mockImplementation(() => (h.transport.state = 'started'));
    h.transport.pause.mockImplementation(() => (h.transport.state = 'paused'));
    h.transport.stop.mockImplementation(() => (h.transport.state = 'stopped'));
    h.start.mockReset().mockResolvedValue(undefined);
    initAudioRuntime(getState, subscribe); // same wiring as App.tsx
    getAudioRuntime();
    expect(h.channels).toHaveLength(getState().doc.tracks.length);
  });

  afterEach(() => resetAudioRuntimeForTests());

  it('setBpm during playback ramps the Transport tempo within 100 ms without stopping or restarting it (Req 1.3)', async () => {
    expect(h.transport.bpm.value).toBe(120); // initial tempo copied from the Project
    await startPlaying();
    h.transport.start.mockClear();

    expect(setBpm(150).ok).toBe(true);

    expect(h.transport.bpm.rampTo).toHaveBeenCalledTimes(1);
    const [bpm, seconds] = h.transport.bpm.rampTo.mock.calls[0]!;
    expect(bpm).toBe(150);
    expect(seconds).toBeGreaterThan(0);
    expect(seconds).toBeLessThanOrEqual(MAX_BPM_RAMP_SECONDS);
    expect(h.transport.stop).not.toHaveBeenCalled();
    expect(h.transport.pause).not.toHaveBeenCalled();
    expect(h.transport.start).not.toHaveBeenCalled();
    expect(h.transport.state).toBe('started');
  });

  it('does not ramp the tempo for a rejected BPM or an unrelated edit', async () => {
    await startPlaying();
    expect(setBpm(300).ok).toBe(false);
    expect(setKey(5).ok).toBe(true);
    expect(setVolume(trackId('bass'), 0.5).ok).toBe(true);
    expect(h.transport.bpm.rampTo).not.toHaveBeenCalled();
  });

  it('setSolo mutes the channels of every other Track, including unmuted ones, until all solos clear (Req 5.10)', async () => {
    await startPlaying();
    expect(channelMutes()).toEqual([false, false, false, false]);

    expect(setSolo(trackId('bass'), true).ok).toBe(true);
    expect(channelMutes()).toEqual([true, false, true, true]);

    expect(setSolo(trackId('melody'), true).ok).toBe(true);
    expect(channelMutes()).toEqual([true, false, true, false]);

    expect(setSolo(trackId('bass'), false).ok).toBe(true);
    expect(channelMutes()).toEqual([true, true, true, false]);

    expect(setSolo(trackId('melody'), false).ok).toBe(true);
    expect(channelMutes()).toEqual([false, false, false, false]);

    // Solo works through channel mute only: no Track volume was ramped and none was stored differently.
    expect(rampCount()).toBe(0);
    expect(getState().doc.tracks.map((t) => t.mixer.volume)).toEqual([0.8, 0.8, 0.8, 0.8]);
    expect(h.transport.stop).not.toHaveBeenCalled();
  });

  it('setMute silences only that channel and keeps the stored and applied volume, so unmute restores it (Req 5.9)', async () => {
    await startPlaying();
    const id = trackId('chords');
    const chords = channelOf('chords');

    expect(setVolume(id, 0.42).ok).toBe(true);
    expect(chords.volume.rampTo).toHaveBeenCalledTimes(1);
    expect(chords.volume.value).toBeCloseTo(toDb(0.42));
    const appliedDb = chords.volume.value;
    const rampsBefore = rampCount();

    expect(setMute(id, true).ok).toBe(true);
    // Applied synchronously inside the store notification, so well inside 50 ms.
    expect(chords.mute).toBe(true);
    expect(channelMutes()).toEqual([false, false, true, false]);
    expect(getState().doc.tracks.find((t) => t.id === id)!.mixer.volume).toBe(0.42);
    expect(chords.volume.value).toBe(appliedDb);
    expect(rampCount()).toBe(rampsBefore);

    expect(setMute(id, false).ok).toBe(true);
    expect(chords.mute).toBe(false);
    expect(getState().doc.tracks.find((t) => t.id === id)!.mixer.volume).toBe(0.42);
    expect(chords.volume.value).toBe(appliedDb);
    expect(rampCount()).toBe(rampsBefore);
    expect(h.transport.stop).not.toHaveBeenCalled();
    expect(h.transport.state).toBe('started');
  });
});
