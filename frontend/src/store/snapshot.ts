// Wires the theory chord detector into the pure domain snapshot builder.
import { buildSnapshot as build } from '../domain/snapshot';
import type { CompositionSnapshot, ProjectDocument } from '../domain/types';
import { detectChordsPerBar } from '../theory/detect';

export const buildCompositionSnapshot = (doc: ProjectDocument): CompositionSnapshot =>
  build(doc, detectChordsPerBar);
