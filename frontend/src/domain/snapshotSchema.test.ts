import { describe, expect, it } from 'vitest';
import { SNAPSHOT_MAX_CHARS, validateSnapshot } from './snapshotSchema';

const valid = (): Record<string, unknown> => ({
  snapshotVersion: 1,
  bpm: 120,
  key: 0,
  scale: 'major',
  loopBars: 2,
  tracks: [
    { type: 'bass', noteCount: 4, lowestPitch: 36, highestPitch: 43, avgVelocity: 90, notesPerBar: 2 },
    { type: 'melody', noteCount: 0, lowestPitch: null, highestPitch: null, avgVelocity: null, notesPerBar: 0 },
  ],
  chordsPerBar: [['C'], []],
  drumSteps: { kick: [0, 8, 16], snare: [4], closed_hat: [], open_hat: [] },
  missingLayers: ['chords', 'melody'],
});

const trackOf = (s: Record<string, unknown>, i: number): Record<string, unknown> =>
  (s.tracks as Array<Record<string, unknown>>)[i] as Record<string, unknown>;

const withChange = (patch: Record<string, unknown>) => ({ ...valid(), ...patch });

describe('validateSnapshot (Req 7.7, 7.8, 7.11)', () => {
  it('accepts a valid snapshot', () => {
    expect(validateSnapshot(valid())).toBeNull();
  });

  it('rejects a bad bpm', () => {
    expect(validateSnapshot(withChange({ bpm: 39 }))?.field).toBe('bpm');
    expect(validateSnapshot(withChange({ bpm: 120.5 }))?.field).toBe('bpm');
  });

  it('rejects null stats when noteCount > 0', () => {
    const s = valid();
    trackOf(s, 0).lowestPitch = null;
    expect(validateSnapshot(s)?.field).toBe('tracks[0].lowestPitch');
  });

  it('rejects non-null stats when noteCount is 0', () => {
    const s = valid();
    trackOf(s, 1).avgVelocity = 64;
    expect(validateSnapshot(s)?.field).toBe('tracks[1].avgVelocity');
  });

  it('rejects a chordsPerBar length that differs from loopBars', () => {
    expect(validateSnapshot(withChange({ chordsPerBar: [['C']] }))?.field).toBe('chordsPerBar');
  });

  it('rejects an empty chord name', () => {
    expect(validateSnapshot(withChange({ chordsPerBar: [[''], []] }))?.field).toBe('chordsPerBar[0]');
  });

  it('rejects an out-of-range or unsorted drum step', () => {
    const base = { snare: [], closed_hat: [], open_hat: [] };
    expect(validateSnapshot(withChange({ drumSteps: { kick: [32], ...base } }))?.field).toBe('drumSteps.kick');
    expect(validateSnapshot(withChange({ drumSteps: { kick: [4, 4], ...base } }))?.field).toBe('drumSteps.kick');
  });

  it('rejects an extra key at the top level and in a track', () => {
    expect(validateSnapshot(withChange({ extra: 1 }))?.field).toBe('extra');
    const s = valid();
    trackOf(s, 0).extra = 1;
    expect(validateSnapshot(s)?.field).toBe('tracks[0].extra');
  });

  it('rejects a string name smuggled into a track', () => {
    const s = valid();
    trackOf(s, 0).name = 'My secret song';
    expect(validateSnapshot(s)).not.toBeNull();
  });

  it('rejects duplicate or unknown missing layers', () => {
    expect(validateSnapshot(withChange({ missingLayers: ['bass', 'bass'] }))).not.toBeNull();
    expect(validateSnapshot(withChange({ missingLayers: ['lead'] }))).not.toBeNull();
  });

  it('rejects an oversize snapshot', () => {
    const big = 'C'.repeat(SNAPSHOT_MAX_CHARS);
    expect(validateSnapshot(withChange({ chordsPerBar: [[big], []] }))?.field).toBe('snapshot');
  });
});

