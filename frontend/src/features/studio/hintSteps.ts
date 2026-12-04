/** First-time guided hint text (design.md, Req 15.2, 15.10). Plain language only. */
export const HINT_STEPS: readonly string[] = [
  'Press Play to hear your song loop. Click the grid to add drum steps.',
  'Coloured blocks are notes. Higher blocks are higher sounds. Left to right is time.',
  'Click Ask the co-producer and it suggests a new part and tells you why.',
  'Press Play on a suggestion to hear it. Press Accept to add it to your song.',
];

/** The step that explains the piano roll blocks (Req 15.10). */
export const NOTES_EXPLANATION_STEP = HINT_STEPS[1] as string;
