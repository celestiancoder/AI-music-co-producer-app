// Pure validators. Each returns null when valid, or a ValidationError naming the field.
// This file imports only from ./types (domain imports nothing else in the app).
import type { DrumLane, DrumPattern, NoteDraft, ProjectDocument, ValidationError } from './types';

export const BPM_MIN = 40;
export const BPM_MAX = 240;
export const PROJECT_NAME_MAX = 100;
export const TRACK_NAME_MAX = 50;
export const REFINEMENT_MAX = 200;
export const MIN_TRACKS = 1;
export const MAX_TRACKS = 16;

const DRUM_LANES: DrumLane[] = ['kick', 'snare', 'closed_hat', 'open_hat'];

const err = (code: string, message: string, field?: string): ValidationError =>
  field === undefined ? { code, message } : { code, message, field };

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);

const intInRange = (
  v: unknown,
  min: number,
  max: number,
  field: string,
  label: string,
): ValidationError | null =>
  isInt(v) && v >= min && v <= max
    ? null
    : err('out_of_range', `${label} must be a whole number from ${min} to ${max}.`, field);

const textLength = (
  v: unknown,
  min: number,
  max: number,
  field: string,
  label: string,
): ValidationError | null =>
  typeof v === 'string' && v.length >= min && v.length <= max
    ? null
    : err('invalid_length', `${label} must be ${min} to ${max} characters long.`, field);

export const validateBpm = (bpm: unknown, field = 'bpm'): ValidationError | null =>
  intInRange(bpm, BPM_MIN, BPM_MAX, field, 'Tempo');

export const validateProjectName = (name: unknown, field = 'name'): ValidationError | null =>
  textLength(name, 1, PROJECT_NAME_MAX, field, 'Project name');

export const validateTrackName = (name: unknown, field = 'name'): ValidationError | null =>
  textLength(name, 1, TRACK_NAME_MAX, field, 'Track name');

export const validateVelocity = (v: unknown, field = 'velocity'): ValidationError | null =>
  intInRange(v, 1, 127, field, 'Velocity');

export const validateRefinementText = (
  text: unknown,
  field = 'refinement',
): ValidationError | null => textLength(text, 1, REFINEMENT_MAX, field, 'Refinement text');

/** Validates pitch, startTick, durationTick and velocity. `prefix` is e.g. "tracks[0].notes[2]". */
export function validateNote(note: NoteDraft, prefix = 'note'): ValidationError | null {
  const f = (name: string) => `${prefix}.${name}`;
  return (
    intInRange(note.pitch, 0, 127, f('pitch'), 'Pitch') ??
    (isInt(note.startTick) && note.startTick >= 0
      ? null
      : err('out_of_range', 'Note start must be a whole number of 0 or more.', f('startTick'))) ??
    (isInt(note.durationTick) && note.durationTick >= 1
      ? null
      : err('out_of_range', 'Note length must be a whole number of 1 or more.', f('durationTick'))) ??
    validateVelocity(note.velocity, f('velocity'))
  );
}

export function validateDrumPattern(p: DrumPattern, prefix = 'drumPattern'): ValidationError | null {
  if (p.stepCount !== 16 && p.stepCount !== 32) {
    return err('invalid_pattern', 'Drum pattern must have 16 or 32 steps.', `${prefix}.stepCount`);
  }
  for (const lane of DRUM_LANES) {
    const row = p.steps?.[lane];
    if (!Array.isArray(row) || row.length !== p.stepCount) {
      return err(
        'invalid_pattern',
        `Drum lane "${lane}" must have exactly ${p.stepCount} steps.`,
        `${prefix}.steps.${lane}`,
      );
    }
  }
  return null;
}

/** Returns the first error found, or null when the whole document is valid. */
export function validateDocument(doc: ProjectDocument): ValidationError | null {
  const bpmError = validateBpm(doc.settings?.bpm, 'settings.bpm');
  if (bpmError) return bpmError;

  const tracks = doc.tracks;
  if (!Array.isArray(tracks) || tracks.length < MIN_TRACKS || tracks.length > MAX_TRACKS) {
    return err('invalid_track_count', `A project needs ${MIN_TRACKS} to ${MAX_TRACKS} tracks.`, 'tracks');
  }

  const trackIds = new Set<string>();
  const noteIds = new Set<string>();
  for (let t = 0; t < tracks.length; t++) {
    const track = tracks[t]!;
    const tp = `tracks[${t}]`;
    if (trackIds.has(track.id)) {
      return err('duplicate_id', `Track id "${track.id}" is used more than once.`, `${tp}.id`);
    }
    trackIds.add(track.id);

    const nameError = validateTrackName(track.name, `${tp}.name`);
    if (nameError) return nameError;

    if (track.drumPattern) {
      const dpError = validateDrumPattern(track.drumPattern, `${tp}.drumPattern`);
      if (dpError) return dpError;
    }

    for (let n = 0; n < track.notes.length; n++) {
      const note = track.notes[n]!;
      const np = `${tp}.notes[${n}]`;
      if (noteIds.has(note.id)) {
        return err('duplicate_id', `Note id "${note.id}" is used more than once.`, `${np}.id`);
      }
      noteIds.add(note.id);
      const noteError = validateNote(note, np);
      if (noteError) return noteError;
    }
  }
  return null;
}
