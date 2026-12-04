// The bundled demo Project (Req 15.7). One source of truth: shared/demo/demo-project.json, which the
// backend seed command also reads. Drums and chords, no bass, so the co-producer has something to add.
import demo from '../../../shared/demo/demo-project.json';
import type { ProjectDocument } from './types';

export const DEMO_PROJECT_NAME: string = demo.name;

/** A fresh deep copy, so callers can never change the bundled data. */
export function createDemoDocument(): ProjectDocument {
  return structuredClone(demo.document) as ProjectDocument;
}
