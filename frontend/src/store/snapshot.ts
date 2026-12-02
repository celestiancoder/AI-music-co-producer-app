// Wires the theory chord detector into the pure domain snapshot builder.
import { buildSnapshot as build } from '../domain/snapshot';
import { validateSnapshot } from '../domain/snapshotSchema';
import type { CompositionSnapshot, ProjectDocument, ValidationError } from '../domain/types';
import { detectChordsPerBar } from '../theory/detect';

export const buildCompositionSnapshot = (doc: ProjectDocument): CompositionSnapshot =>
  build(doc, detectChordsPerBar);

export const SNAPSHOT_INVALID_MESSAGE = 'The song summary is invalid.';

export type ValidatedSnapshotResult =
  | { ok: true; snapshot: CompositionSnapshot }
  | { ok: false; error: ValidationError };

/** Builds then validates. On failure the caller must not send it and shows SNAPSHOT_INVALID_MESSAGE.
 *  Reads the document only; the Project_Store is never changed. */
export function buildValidatedSnapshot(doc: ProjectDocument): ValidatedSnapshotResult {
  const snapshot = buildCompositionSnapshot(doc);
  const error = validateSnapshot(snapshot);
  if (error) return { ok: false, error: { ...error, message: SNAPSHOT_INVALID_MESSAGE } };
  return { ok: true, snapshot };
}
