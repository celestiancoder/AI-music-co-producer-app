// Read-only, pure selectors over the Project state. audio/ may import this file
// (and only this file) from store/. Nothing here writes to a store.
import type { Layer, ProjectDocument, Track } from '../domain/types';

/** Minimal shape the selectors need, so they accept ProjectState or a test fixture. */
export interface DocState {
  doc: ProjectDocument;
}

/**
 * Ids of Tracks that should sound (Req 5.9, 5.10).
 * Not muted, and if any Track is soloed, also soloed. A muted Track is silent even when soloed.
 * Returned in Track list order.
 */
export function selectAudibleTrackIds(state: DocState): string[] {
  const tracks = state.doc.tracks;
  const anySolo = tracks.some((t) => t.mixer.solo);
  return tracks.filter((t) => !t.mixer.mute && (!anySolo || t.mixer.solo)).map((t) => t.id);
}

export const selectBpm = (state: DocState): number => state.doc.settings.bpm;

/** Loop_Region length in bars (1..8). */
export const selectLoopBars = (state: DocState): number => state.doc.settings.loop.bars;

/** Whether the Loop_Region is active. */
export const selectLoopEnabled = (state: DocState): boolean => state.doc.settings.loop.enabled;

/**
 * The Track that receives a Suggestion for `layer`: the first Track, in list order,
 * whose type equals the layer, or null when none exists (Req 8.23).
 */
export function resolveTargetTrack(project: ProjectDocument, layer: Layer): Track | null {
  return project.tracks.find((t) => t.type === layer) ?? null;
}
