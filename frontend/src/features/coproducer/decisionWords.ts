// Plain words for decision outcomes and pattern features, shared by the memory view and card citations.
import type { Outcome, PatternFeatures } from '../../domain/types';

export const OUTCOME_WORDS: Record<Outcome, string> = {
  accepted: 'You accepted',
  rejected: 'You rejected',
  refined: 'You asked to refine',
  modified: 'You edited',
};

/** Plain words for the notable features of a pattern. */
export function featureWords(f: PatternFeatures): string[] {
  const words: string[] = [];
  if (f.density === 'high') words.push('busy');
  if (f.density === 'low') words.push('sparse');
  if (f.span === 'wide') words.push('wide range');
  if (f.span === 'narrow') words.push('narrow range');
  if (f.register === 'low') words.push('low notes');
  if (f.register === 'high') words.push('high notes');
  if (f.rhythm === 'syncopated') words.push('syncopated');
  if (f.rhythm === 'sustained') words.push('long notes');
  if (f.rhythm === 'four_on_floor') words.push('four on the floor');
  return words;
}
