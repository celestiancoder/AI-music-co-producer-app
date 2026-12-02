import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
  const log: Array<{ kind: string; method: string; args: unknown[] }> = [];
  const instances: Array<{ kind: string; options: unknown; connect: ReturnType<typeof vi.fn> }> = [];
  const make = (kind: string) =>
    class {
      kind = kind;
      options: unknown;
      connect = vi.fn();
      dispose = vi.fn();
      constructor(...a: unknown[]) {
        this.options = a;
        instances.push(this);
      }
      triggerAttackRelease(...args: unknown[]) {
        log.push({ kind, method: 'triggerAttackRelease', args });
      }
      triggerRelease(...args: unknown[]) {
        log.push({ kind, method: 'triggerRelease', args });
      }
    };
  return {
    log,
    instances,
    classes: {
      Gain: make('Gain'),
      Filter: make('Filter'),
      Synth: make('Synth'),
      PolySynth: make('PolySynth'),
      MembraneSynth: make('MembraneSynth'),
      NoiseSynth: make('NoiseSynth'),
    },
  };
});

vi.mock('tone', () => h.classes);

import {
  CHOKE_MAX_SECONDS,
  DRUM_LANES,
  OPEN_HAT_RELEASE_SECONDS,
  TRACK_TYPES,
  createVoices,
} from './voices';

describe('audio voices', () => {
  beforeEach(() => {
    h.log.length = 0;
    h.instances.length = 0;
  });

  it('has an output and a playable voice for every track type', () => {
    const v = createVoices();
    for (const t of TRACK_TYPES) expect(v.outputs[t]).toBeDefined();
    for (const t of ['bass', 'chords', 'melody', 'lead'] as const) {
      v.triggerNote(t, 69, 0.5, 1, 127);
      const last = h.log[h.log.length - 1];
      expect(last?.kind).toBe('PolySynth');
      expect(last?.args).toEqual([440, 0.5, 1, 1]);
    }
    for (const lane of DRUM_LANES) v.triggerDrum(lane, 2, 64);
    expect(h.log.filter((e) => e.method === 'triggerAttackRelease')).toHaveLength(8);
  });

  it('connects each voice output to the destination chosen by the caller', () => {
    const dest = { id: 'dest' };
    const keys: string[] = [];
    createVoices((k) => {
      keys.push(k);
      return dest as never;
    });
    expect(keys.sort()).toEqual([...TRACK_TYPES].sort());
    const gains = h.instances.filter((i) => i.kind === 'Gain');
    gains.forEach((g) => expect(g.connect).toHaveBeenCalledWith(dest));
  });

  it('releases the open hat at the closed hat time, before the closed hat starts (Req 2.7)', () => {
    const v = createVoices();
    v.triggerDrum('open_hat', 1.0, 100);
    v.triggerDrum('closed_hat', 1.25, 100);
    const [open, release, closed] = h.log;
    expect(open).toMatchObject({ kind: 'NoiseSynth', method: 'triggerAttackRelease' });
    expect(release).toMatchObject({ kind: 'NoiseSynth', method: 'triggerRelease', args: [1.25] });
    expect(closed).toMatchObject({ method: 'triggerAttackRelease' });
    expect(closed?.args[1]).toBe(1.25);
    // The open hat release is short enough to be silent within 20 ms.
    expect(OPEN_HAT_RELEASE_SECONDS).toBeLessThanOrEqual(CHOKE_MAX_SECONDS);
    const openSynth = h.instances.filter((i) => i.kind === 'NoiseSynth')[2];
    expect(JSON.stringify(openSynth?.options)).toContain(`"release":${OPEN_HAT_RELEASE_SECONDS}`);
  });

  it('does not choke on kick, snare or open hat hits', () => {
    const v = createVoices();
    v.triggerDrum('kick', 0, 100);
    v.triggerDrum('snare', 0, 100);
    v.triggerDrum('open_hat', 0, 100);
    expect(h.log.some((e) => e.method === 'triggerRelease')).toBe(false);
  });

  it('disposeAll disposes every node', () => {
    const v = createVoices();
    v.disposeAll();
    h.instances.forEach((i) => expect((i as unknown as { dispose: ReturnType<typeof vi.fn> }).dispose).toHaveBeenCalled());
  });
});
