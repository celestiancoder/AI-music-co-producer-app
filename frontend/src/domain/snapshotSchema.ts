// Structural validator for the CompositionSnapshot (Req 7.7, 7.8, 7.11).
// Pure. Imports only from the domain. Unknown keys are rejected so a name or
// free text can never slip into what is sent to the AI.
import type { ValidationError } from './types';

const SCALES = ['major', 'natural_minor'];
const TRACK_TYPES = ['drums', 'bass', 'chords', 'melody', 'lead'];
const LAYERS = ['drums', 'bass', 'chords', 'melody'];
const LANES = ['kick', 'snare', 'closed_hat', 'open_hat'];
const STEPS_PER_BAR = 16;
const MAX_TRACKS = 16;
const TOP_KEYS = [
  'snapshotVersion', 'bpm', 'key', 'scale', 'loopBars', 'tracks', 'chordsPerBar', 'drumSteps', 'missingLayers',
];
const TRACK_KEYS = ['type', 'noteCount', 'lowestPitch', 'highestPitch', 'avgVelocity', 'notesPerBar'];

/**
 * Size guard. We estimate tokens as characters / 4 (a common rough rule for JSON text).
 * The limit is 4,000 tokens, so 16,000 characters. We use 12,000 characters (about 3,000
 * tokens) to leave room for the prompt text around the snapshot.
 */
export const SNAPSHOT_MAX_CHARS = 12_000;
export const estimateTokens = (json: string): number => Math.ceil(json.length / 4);

const fail = (message: string, field: string): ValidationError => ({ code: 'invalid_snapshot', message, field });
const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);
const intIn = (v: unknown, lo: number, hi: number): boolean => isInt(v) && v >= lo && v <= hi;
const extraKey = (o: Record<string, unknown>, allowed: string[]): string | undefined =>
  Object.keys(o).find((k) => !allowed.includes(k));

function validateTrack(t: unknown, i: number): ValidationError | null {
  const f = `tracks[${i}]`;
  if (!isObj(t)) return fail('Track summary must be an object.', f);
  const extra = extraKey(t, TRACK_KEYS);
  if (extra) return fail(`Unknown field "${extra}".`, `${f}.${extra}`);
  if (typeof t.type !== 'string' || !TRACK_TYPES.includes(t.type)) return fail('Unknown track type.', `${f}.type`);
  if (!isInt(t.noteCount) || t.noteCount < 0) return fail('noteCount must be an integer of 0 or more.', `${f}.noteCount`);
  const empty = t.noteCount === 0;
  for (const k of ['lowestPitch', 'highestPitch', 'avgVelocity'] as const) {
    const v = t[k];
    if (empty) {
      if (v !== null) return fail(`${k} must be null when there are no notes.`, `${f}.${k}`);
    } else if (!intIn(v, 0, 127)) {
      return fail(`${k} must be an integer from 0 to 127 when there are notes.`, `${f}.${k}`);
    }
  }
  if (typeof t.notesPerBar !== 'number' || !Number.isFinite(t.notesPerBar) || t.notesPerBar < 0) {
    return fail('notesPerBar must be a number of 0 or more.', `${f}.notesPerBar`);
  }
  return null;
}

export function validateSnapshot(snapshot: unknown): ValidationError | null {
  if (!isObj(snapshot)) return fail('Snapshot must be an object.', 'snapshot');
  const extra = extraKey(snapshot, TOP_KEYS);
  if (extra) return fail(`Unknown field "${extra}".`, extra);
  if (snapshot.snapshotVersion !== 1) return fail('snapshotVersion must be 1.', 'snapshotVersion');
  if (!intIn(snapshot.bpm, 40, 240)) return fail('bpm must be an integer from 40 to 240.', 'bpm');
  if (!intIn(snapshot.key, 0, 11)) return fail('key must be an integer from 0 to 11.', 'key');
  if (typeof snapshot.scale !== 'string' || !SCALES.includes(snapshot.scale)) return fail('Unsupported scale.', 'scale');
  if (!intIn(snapshot.loopBars, 1, 8)) return fail('loopBars must be an integer from 1 to 8.', 'loopBars');
  const bars = snapshot.loopBars as number;

  if (!Array.isArray(snapshot.tracks) || snapshot.tracks.length > MAX_TRACKS) {
    return fail(`tracks must be a list of at most ${MAX_TRACKS}.`, 'tracks');
  }
  for (let i = 0; i < snapshot.tracks.length; i++) {
    const e = validateTrack(snapshot.tracks[i], i);
    if (e) return e;
  }

  const cpb = snapshot.chordsPerBar;
  if (!Array.isArray(cpb) || cpb.length !== bars) return fail('chordsPerBar must have one entry per bar.', 'chordsPerBar');
  for (let b = 0; b < cpb.length; b++) {
    const bar: unknown = cpb[b];
    if (!Array.isArray(bar) || !bar.every((c) => typeof c === 'string' && c.length > 0)) {
      return fail('Each bar must be a list of non-empty chord names.', `chordsPerBar[${b}]`);
    }
  }

  const drums = snapshot.drumSteps;
  if (!isObj(drums)) return fail('drumSteps must be an object.', 'drumSteps');
  const dExtra = extraKey(drums, LANES);
  if (dExtra) return fail(`Unknown drum lane "${dExtra}".`, `drumSteps.${dExtra}`);
  const maxStep = STEPS_PER_BAR * bars - 1;
  for (const lane of LANES) {
    const steps = drums[lane];
    const f = `drumSteps.${lane}`;
    if (!Array.isArray(steps)) return fail('Drum lane must be a list.', f);
    for (let i = 0; i < steps.length; i++) {
      const s: unknown = steps[i];
      if (!intIn(s, 0, maxStep)) return fail(`Drum step must be an integer from 0 to ${maxStep}.`, f);
      if (i > 0 && (s as number) <= (steps[i - 1] as number)) return fail('Drum steps must be ascending and unique.', f);
    }
  }

  const ml = snapshot.missingLayers;
  if (!Array.isArray(ml) || !ml.every((l) => typeof l === 'string' && LAYERS.includes(l)) || new Set(ml).size !== ml.length) {
    return fail('missingLayers must be unique layer names.', 'missingLayers');
  }

  if (JSON.stringify(snapshot).length > SNAPSHOT_MAX_CHARS) {
    return fail('The song summary is too large.', 'snapshot');
  }
  return null;
}
