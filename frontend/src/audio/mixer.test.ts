import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '../domain/types';
import type { DocState } from '../store/selectors';
import { createDefaultDocument } from '../store/projectStore';

const h = vi.hoisted(() => {
  const channels: Array<{
    volume: { rampTo: ReturnType<typeof vi.fn> };
    mute: boolean;
    connect: ReturnType<typeof vi.fn>;
    dispose: ReturnType<typeof vi.fn>;
    opts: { volume: number };
  }> = [];
  class Channel {
    volume = { rampTo: vi.fn() };
    mute = false;
    connect = vi.fn();
    dispose = vi.fn();
    opts: { volume: number };
    constructor(opts: { volume: number }) {
      this.opts = opts;
      channels.push(this);
    }
  }
  class Limiter {
    connect = vi.fn();
    dispose = vi.fn();
  }
  const voiceSets: Array<{ types: readonly string[]; dest: unknown; disposeAll: ReturnType<typeof vi.fn> }> = [];
  return { channels, Channel, Limiter, voiceSets };
});

vi.mock('tone', () => ({
  Channel: h.Channel,
  Limiter: h.Limiter,
  getDestination: () => ({ name: 'destination' }),
  gainToDb: (g: number) => 20 * Math.log10(g),
}));
vi.mock('./voices', () => ({
  createVoices: (destFor: (k: string) => unknown, types: readonly string[] = ['all']) => {
    const set = { types, dest: destFor?.(types[0] as string), disposeAll: vi.fn() };
    h.voiceSets.push(set);
    return { ...set, triggerNote: vi.fn(), triggerDrum: vi.fn() };
  },
}));

import { createMixer } from './mixer';

const mk = (id: string, over: Partial<Track['mixer']> = {}, type: Track['type'] = 'melody'): Track => ({
  id,
  name: id,
  type,
  voicePreset: 'x',
  mixer: { volume: 0.8, mute: false, solo: false, ...over },
  notes: [],
});
const state = (tracks: Track[]): DocState => {
  const doc = createDefaultDocument();
  doc.tracks = tracks;
  return { doc };
};

describe('mixer', () => {
  beforeEach(() => {
    h.channels.length = 0;
    h.voiceSets.length = 0;
  });

  it('gives two Tracks of the same type separate channels and voices', () => {
    const m = createMixer();
    const a = mk('a');
    const b = mk('b', { volume: 0.2 });
    m.sync(state([a, b]));
    expect(m.channelCount()).toBe(2);
    expect(m.voicesFor(a)).not.toBe(m.voicesFor(b));
    expect(h.voiceSets.map((s) => s.types)).toEqual([['melody'], ['melody']]);
    expect(h.channels[0]?.opts.volume).not.toBe(h.channels[1]?.opts.volume);
    expect(h.voiceSets[0]?.dest).toBe(h.channels[0]);
    expect(h.voiceSets[1]?.dest).toBe(h.channels[1]);
  });

  it('ramps volume over 10 ms only for the Track whose volume changed', () => {
    const m = createMixer();
    m.sync(state([mk('a'), mk('b')]));
    m.sync(state([mk('a', { volume: 0.5 }), mk('b')]));
    expect(h.channels[0]?.volume.rampTo).toHaveBeenCalledTimes(1);
    expect(h.channels[0]?.volume.rampTo.mock.calls[0]?.[1]).toBe(0.01);
    expect(h.channels[1]?.volume.rampTo).not.toHaveBeenCalled();
  });

  it('mutes a Track on its channel without changing its volume (Req 5.9)', () => {
    const m = createMixer();
    m.sync(state([mk('a')]));
    const before = h.channels[0]?.volume.rampTo.mock.calls.length;
    const muted = state([mk('a', { mute: true })]);
    m.sync(muted);
    expect(h.channels[0]?.mute).toBe(true);
    expect(h.channels[0]?.volume.rampTo.mock.calls.length).toBe(before);
    expect(muted.doc.tracks[0]?.mixer.volume).toBe(0.8);
    m.sync(state([mk('a')]));
    expect(h.channels[0]?.mute).toBe(false);
  });

  it('silences other Tracks while one is soloed (Req 5.10)', () => {
    const m = createMixer();
    m.sync(state([mk('a'), mk('b'), mk('c')]));
    m.sync(state([mk('a'), mk('b', { solo: true }), mk('c')]));
    expect(h.channels.map((c) => c.mute)).toEqual([true, false, true]);
  });

  it('creates channels for new Tracks and disposes channels of removed Tracks', () => {
    const m = createMixer();
    m.sync(state([mk('a')]));
    m.sync(state([mk('a'), mk('b', {}, 'bass')]));
    expect(m.channelCount()).toBe(2);
    m.sync(state([mk('b', {}, 'bass')]));
    expect(m.channelCount()).toBe(1);
    expect(h.channels[0]?.dispose).toHaveBeenCalled();
    expect(h.voiceSets[0]?.disposeAll).toHaveBeenCalled();
    expect(h.channels[1]?.dispose).not.toHaveBeenCalled();
  });
});
