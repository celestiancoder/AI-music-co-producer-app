import { describe, expect, it } from 'vitest';
import { loadVectors } from './vectors';

// Supports Correctness Property 28 (shared vectors), Requirement 9.11.
describe('loadVectors', () => {
  it('loads the sample vector file with name, input and expected', () => {
    const vectors = loadVectors<{ pitch: number }, boolean>('sample');
    expect(vectors).toHaveLength(2);
    for (const v of vectors) {
      expect(typeof v.name).toBe('string');
      expect(v.input).toBeDefined();
      expect(typeof v.expected).toBe('boolean');
    }
  });

  it('throws a clear error for a missing file', () => {
    expect(() => loadVectors('does-not-exist')).toThrow(/not found/);
  });
});
