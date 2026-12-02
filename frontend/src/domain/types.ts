// Shared domain types. Pure types only: this file imports nothing from the app.
// Wire types will later come from the generated OpenAPI file; these mirror design.md
// so the store, theory and audio modules can be built before the generator runs.

/** 0 = C ... 11 = B */
export type PitchClass = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11;
export type ScaleId = 'major' | 'natural_minor';
export type Layer = 'drums' | 'bass' | 'chords' | 'melody';
export type TrackType = Layer | 'lead';
export type DrumLane = 'kick' | 'snare' | 'closed_hat' | 'open_hat';
export type ChordName = string;

export interface Note {
  id: string;
  /** integer 0..127 */
  pitch: number;
  /** integer >= 0, in ticks (480 per quarter note) */
  startTick: number;
  /** integer >= 1, in ticks */
  durationTick: number;
  /** integer 1..127 */
  velocity: number;
}
export type NoteDraft = Omit<Note, 'id'>;

export interface DrumPattern {
  stepCount: 16 | 32;
  /** each array has length === stepCount; the pattern repeats every stepCount steps */
  steps: Record<DrumLane, boolean[]>;
}

export interface MixerSettings {
  /** 0..1 */
  volume: number;
  mute: boolean;
  solo: boolean;
}

export interface Track {
  id: string;
  /** 1..50 chars */
  name: string;
  type: TrackType;
  voicePreset: string;
  mixer: MixerSettings;
  /** empty for drums */
  notes: Note[];
  /** only when type === 'drums' */
  drumPattern?: DrumPattern;
}

export interface LoopRegion {
  /** 1..8 */
  bars: number;
  enabled: boolean;
}

export interface ProjectSettings {
  /** 40..240 */
  bpm: number;
  key: PitchClass;
  scale: ScaleId;
  loop: LoopRegion;
}

export interface ProjectDocument {
  schemaVersion: number;
  settings: ProjectSettings;
  /** 1..16 */
  tracks: Track[];
}

export interface StoredProject {
  id: string;
  name: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
  document: ProjectDocument;
}

export interface CompositionSnapshot {
  snapshotVersion: 1;
  bpm: number;
  key: PitchClass;
  scale: ScaleId;
  loopBars: number;
  tracks: Array<{
    type: TrackType;
    noteCount: number;
    lowestPitch: number | null;
    highestPitch: number | null;
    avgVelocity: number | null;
    notesPerBar: number;
  }>;
  chordsPerBar: string[][];
  drumSteps: Record<DrumLane, number[]>;
  missingLayers: Layer[];
}

export type CandidatePattern =
  | { kind: 'notes'; notes: NoteDraft[] }
  | { kind: 'drums'; stepCount: 16 | 32; steps: Record<DrumLane, number[]> };

export type FallbackCause =
  | 'network_error'
  | 'rate_limited'
  | 'timeout'
  | 'schema_invalid'
  | 'safety_block'
  | 'empty_candidates';

export type Provider = 'gemini' | 'rule_based';

export interface Suggestion {
  id: string;
  layer: Layer;
  title: string;
  plainDescription: string;
  rationale: string;
  citedDecisionIds: string[];
  pattern: CandidatePattern;
  provider: Provider;
}

export type Outcome = 'accepted' | 'rejected' | 'refined' | 'modified';

export interface PatternFeatures {
  density: 'low' | 'medium' | 'high';
  span: 'none' | 'narrow' | 'medium' | 'wide';
  register: 'none' | 'low' | 'mid' | 'high';
  rhythm: 'sustained' | 'straight' | 'syncopated' | 'four_on_floor';
}

export interface EditSummary {
  notesAdded: number;
  notesRemoved: number;
  avgPitchShift: number;
}

export interface DecisionRecord {
  id: string;
  projectId: string;
  suggestionId: string;
  layer: Layer;
  outcome: Outcome;
  provider: string;
  features: PatternFeatures;
  editSummary: EditSummary | null;
  createdAt: string;
}

export interface DecisionMemorySummary {
  countsByLayer: Record<Layer, Record<Outcome, number>>;
  featureStats: Record<Layer, Record<string, Record<Outcome, number>>>;
  blockedFeatures: Record<Layer, string[]>;
  recent: Array<{
    id: string;
    layer: Layer;
    outcome: Outcome;
    features: PatternFeatures;
    createdAt: string;
  }>;
}

export interface Notice {
  code: 'fallback' | 'suggestion_discarded' | 'cache_hit' | 'memory_exhausted';
  cause?: FallbackCause;
  message: string;
}

/** Answer of the recommend endpoint: 1..3 suggestions for one layer. */
export interface AiRecommendResponse {
  requestId: string;
  provider: Provider;
  model: string | null;
  promptVersion: string | null;
  targetLayer: Layer;
  suggestions: Suggestion[];
  notices: Notice[];
}

/** What the client sends when the user decides on a suggestion. */
export interface NewDecision {
  id: string;
  suggestionId: string;
  layer: Layer;
  outcome: 'accepted' | 'rejected' | 'refined';
  provider: string;
  pattern: CandidatePattern;
  citedDecisionIds: string[];
  requestId?: string | null;
  createdAt: string;
}

// ---- Store-only and UI-only types (never persisted in the Project document) ----

/** Grid divisions offered by the piano roll. */
export type GridDivision = '1/4' | '1/8' | '1/16';

export type EditorTool = 'draw' | 'select' | 'erase';

export type SaveStatus = 'saved' | 'dirty' | 'saving' | 'error' | 'conflict';

export type ValidationError = { code: string; message: string; field?: string };

/** Result returned by every named store action. */
export type ActionResult = { ok: true } | { ok: false; error: ValidationError };

/** Mode for inserting generated or accepted notes into a track. */
export type InsertMode = 'replace' | 'add';

/** State kept next to the document, outside it. */
export interface ProjectMeta {
  projectId: string | null;
  name: string;
  revision: number;
  version: number;
  savedVersion: number;
  saveStatus: SaveStatus;
}
