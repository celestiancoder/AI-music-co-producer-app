// Time is stored in ticks. Convert to seconds only at the audio boundary.

/** Ticks per quarter note. */
export const PPQ = 480;

/** Ticks in one bar of 4/4 (1920). */
export const barTicks = 4 * PPQ;

/** Ticks in one 16th note (120). */
export const stepTicks = PPQ / 4;

/** ticks / PPQ * 60 / bpm */
export const ticksToSeconds = (ticks: number, bpm: number): number => ((ticks / PPQ) * 60) / bpm;

/** Math.round(sec * bpm / 60 * PPQ) */
export const secondsToTicks = (sec: number, bpm: number): number =>
  Math.round(((sec * bpm) / 60) * PPQ);
