import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DrumLane, Note, Track } from '../domain/types';
import type { DocState } from '../store/selectors';

const mocks = vi.hoisted(() => {
  const transport = {
    scheduleRepeat: vi.fn(),
    clear: vi.fn(),
    getTicksAtTime: vi.fn(() => 0),
  };
  return { transport };
});

vi.mock('tone', () => ({ getTransport: () => mocks.transport }));

import { DRUM_VELOCITY, createScheduler, hitsInWindow } from './scheduler';

const LOOP = 1920; // 1 bar
const note = (id: string, startTick: number, pitch = 60): Note => ({
  id,
  pitch,
  startTick,
  durationTick: 240,
  velocity: 90,
});
const track = (notes: Note[], over: Partial<Track> = {}): Track => ({
  id: 't1',
  name: 'T',
  type: 'melody',
  voicePreset: 'x',
  mixer: { volume: 1, mute: false, solo: false },
  notes,
  ...over,
});
const drums = (stepCount: 16 | 32, on: Partial<Record<DrumLane, number[]>>): Track => {
  const steps = { kick: [], snare: [], closed_hat: [], open_hat: [] } as unknown as Record<DrumLane, boolean[]>;
  for (const l of Object.keys(steps) as DrumLane[]) {
    steps[l] = Array.from({ length: stepCount }, (_, i) => (on[l] ?? []).includes(i));
  }
  return track([], { id: 'd', type: 'drums', drumPattern: { stepCount, steps } });
};

describe('hitsInWindow', () => {
  it('returns notes starting in [start, end) with offsets, excluding the end boundary', () => {
    const t = track([note('a', 120), note('b', 150), note('c', 240)]);
    const hits = hitsInWindow(t, 120, 240, LOOP);
    expect(hits.map((h) => [h.kind === 'note' && h.note.id, h.offsetTicks])).toEqual([
      ['a', 0],
      ['b', 30],
    ]);
  });

  it('never plays a note at exactly loopTicks (no double trigger at the loop point)', () => {
    const t = track([note('end', LOOP), note('start', 0)]);
    expect(hitsInWindow(t, LOOP - 120, LOOP, LOOP)).toEqual([]);
    expect(hitsInWindow(t, 0, 120, LOOP)).toHaveLength(1);
  });

  it('wraps a window that runs past the loop end back to tick 0', () => {
    const t = track([note('last', LOOP - 60), note('first', 30)]);
    const hits = hitsInWindow(t, LOOP - 120, LOOP + 120, LOOP);
    expect(hits.map((h) => [h.kind === 'note' && h.note.id, h.offsetTicks])).toEqual([
      ['last', 60],
      ['first', 150],
    ]);
  });

  it('repeats a 16-step drum pattern every bar', () => {
    const d = drums(16, { kick: [0, 8] });
    const loop = LOOP * 2;
    const ticks = (from: number) =>
      hitsInWindow(d, from, from + 120, loop).map((h) => h.kind === 'drum' && h.lane);
    expect(ticks(0)).toEqual(['kick']);
    expect(ticks(960)).toEqual(['kick']);
    expect(ticks(LOOP)).toEqual(['kick']); // second repetition
    expect(ticks(LOOP + 960)).toEqual(['kick']);
    expect(ticks(120)).toEqual([]);
  });

  it('plays a 32-step pattern across two bars without repeating early', () => {
    const d = drums(32, { snare: [16] });
    const loop = LOOP * 2;
    expect(hitsInWindow(d, LOOP, LOOP + 120, loop)).toHaveLength(1);
    expect(hitsInWindow(d, 0, 120, loop)).toHaveLength(0);
    expect(hitsInWindow(d, 0, loop, loop)).toHaveLength(1);
  });

  it('is silent for an empty track and a drum track without a pattern', () => {
    expect(hitsInWindow(track([]), 0, 120, LOOP)).toEqual([]);
    expect(hitsInWindow(track([], { type: 'drums' }), 0, 120, LOOP)).toEqual([]);
  });

  it('reflects a changed notes array (new reference) without any rebuild call', () => {
    const notes = [note('a', 0)];
    expect(hitsInWindow(track(notes), 0, 120, LOOP)).toHaveLength(1);
    expect(hitsInWindow(track([...notes, note('b', 10)]), 0, 120, LOOP)).toHaveLength(2);
  });
});

const firstCallback = (): ((t: number) => void) => mocks.transport.scheduleRepeat.mock.calls[0]![0];

describe('createScheduler', () => {
  beforeEach(() => {
    mocks.transport.scheduleRepeat.mockReset().mockReturnValue(7);
    mocks.transport.clear.mockReset();
    mocks.transport.getTicksAtTime.mockReset().mockImplementation(() => 0);
  });

  const makeState = (tracks: Track[]): DocState =>
    ({ doc: { settings: { bpm: 120, loop: { bars: 1, enabled: true } }, tracks } }) as unknown as DocState;

  it('schedules every 120 ticks and clears on halt', () => {
    const s = createScheduler({ getState: () => makeState([]), voices: { triggerNote: vi.fn(), triggerDrum: vi.fn() } });
    s.onPlay();
    s.onPlay();
    expect(mocks.transport.scheduleRepeat).toHaveBeenCalledTimes(1);
    expect(mocks.transport.scheduleRepeat.mock.calls[0]?.slice(1)).toEqual(['120i', 0]);
    s.onHalt();
    expect(mocks.transport.clear).toHaveBeenCalledWith(7);
  });

  it('runs silently on an empty project', () => {
    const voices = { triggerNote: vi.fn(), triggerDrum: vi.fn() };
    createScheduler({ getState: () => makeState([]), voices }).onPlay();
    const cb = firstCallback();
    expect(() => cb(0)).not.toThrow();
    expect(voices.triggerNote).not.toHaveBeenCalled();
  });

  it('picks up a note edited between passes, converts ticks to seconds, and honours mute', () => {
    let state = makeState([track([note('a', 0, 60)])]);
    const voices = { triggerNote: vi.fn(), triggerDrum: vi.fn() };
    createScheduler({ getState: () => state, voices }).onPlay();
    const cb = firstCallback();

    cb(1);
    expect(voices.triggerNote).toHaveBeenLastCalledWith('melody', 60, 0.25, 1, 90); // 240 ticks at 120 BPM

    // edit: new notes array with a different pitch, same scheduler instance
    state = makeState([track([note('a', 0, 72)])]);
    cb(2);
    expect(voices.triggerNote).toHaveBeenLastCalledWith('melody', 72, 0.25, 2, 90);

    // mute is read at schedule time
    voices.triggerNote.mockClear();
    state = makeState([track([note('a', 0, 72)], { mixer: { volume: 1, mute: true, solo: false } })]);
    cb(3);
    expect(voices.triggerNote).not.toHaveBeenCalled();
  });

  it('uses each Track\'s own voices when given a voices function (per-Track gain stage)', () => {
    const a = { triggerNote: vi.fn(), triggerDrum: vi.fn() };
    const b = { triggerNote: vi.fn(), triggerDrum: vi.fn() };
    const state = makeState([track([note('a', 0)], { id: 'a' }), track([note('b', 0)], { id: 'b' })]);
    createScheduler({ getState: () => state, voices: (t) => (t.id === 'a' ? a : b) }).onPlay();
    firstCallback()(1);
    expect(a.triggerNote).toHaveBeenCalledTimes(1);
    expect(b.triggerNote).toHaveBeenCalledTimes(1);
  });

  it('triggers drum hits with the offset converted to seconds', () => {
    const voices = { triggerNote: vi.fn(), triggerDrum: vi.fn() };
    const state = makeState([drums(16, { kick: [0] })]);
    createScheduler({ getState: () => state, voices }).onPlay();
    const cb = firstCallback();
    cb(0);
    expect(voices.triggerDrum).toHaveBeenCalledWith('kick', 0, DRUM_VELOCITY);
  });
});
