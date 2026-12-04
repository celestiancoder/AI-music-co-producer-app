// "What you get": a lighter timeline of the main features. Each node uses its layer colour.
import { TimelineSection, type TimelineEntry } from './Timeline';

export const FEATURES: readonly TimelineEntry[] = [
  { layer: 'drums', title: 'Four layers', text: 'Drums, bass, chords and a melody, each in its own colour.' },
  { layer: 'chords', title: 'Ideas in plain words', text: 'Every suggestion has a short title, a reason and a small picture.' },
  { layer: 'melody', title: 'Hear it first', text: 'Play an idea over your song before you decide.' },
  { layer: 'bass', title: 'It remembers', text: 'What you accept and what you skip shapes the next ideas.' },
  { layer: 'lead', title: 'Your song, saved', text: 'Save your projects and pick them up from the home page.' },
];

export function FeatureRow() {
  return (
    <TimelineSection id="features-heading" eyebrow="Built in" title="What you get" entries={FEATURES} />
  );
}
