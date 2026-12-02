import { describe, expect, it } from 'vitest';
import { createDefaultDocument } from './projectStore';
import { buildValidatedSnapshot } from './snapshot';

describe('buildValidatedSnapshot (Req 7.7, 7.11)', () => {
  it('returns ok for a default document', () => {
    expect(buildValidatedSnapshot(createDefaultDocument()).ok).toBe(true);
  });

  it('returns the fixed message when the built snapshot is invalid', () => {
    const doc = createDefaultDocument();
    doc.settings.bpm = 500;
    const r = buildValidatedSnapshot(doc);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.message).toBe('The song summary is invalid.');
  });
});
