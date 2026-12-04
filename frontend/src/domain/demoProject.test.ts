import { describe, expect, it } from 'vitest';
import { createDemoDocument, DEMO_PROJECT_NAME } from './demoProject';
import { validateDocument, validateProjectName } from './validation';

describe('bundled demo project (Req 15.7)', () => {
  it('passes the document and name validators', () => {
    expect(validateDocument(createDemoDocument())).toBeNull();
    expect(validateProjectName(DEMO_PROJECT_NAME)).toBeNull();
  });

  it('has drums and chords with notes, and no bass', () => {
    const doc = createDemoDocument();
    const types = doc.tracks.map((t) => t.type);
    expect(types).toContain('drums');
    expect(types).toContain('chords');
    expect(types).not.toContain('bass');
    expect(doc.tracks.find((t) => t.type === 'chords')!.notes.length).toBeGreaterThan(0);
  });

  it('returns an independent copy each call', () => {
    const a = createDemoDocument();
    a.settings.bpm = 200;
    expect(createDemoDocument().settings.bpm).toBe(95);
  });
});
