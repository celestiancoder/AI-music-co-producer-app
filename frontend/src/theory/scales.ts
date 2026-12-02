// Scale tables and in-scale test. Pure: imports only domain types.
import type { PitchClass, ScaleId } from '../domain/types';

/** Semitone offsets from the key's root (the root is 0). */
export const SCALE_INTERVALS: Record<ScaleId, readonly number[]> = {
  major: [0, 2, 4, 5, 7, 9, 11],
  natural_minor: [0, 2, 3, 5, 7, 8, 10],
};

/** True when the MIDI pitch belongs to the scale built on `key`. Works for any integer pitch. */
export const isInScale = (pitch: number, key: PitchClass, scale: ScaleId): boolean => {
  const offset = (((pitch - key) % 12) + 12) % 12;
  return SCALE_INTERVALS[scale].includes(offset);
};
