import { AskIcon, BeatIcon, PreviewIcon, RefineIcon } from './assets/StepIcons';
import { TimelineSection, type TimelineEntry } from './Timeline';

export const HOW_IT_WORKS: readonly TimelineEntry[] = [
  {
    title: 'Build a beat',
    text: 'Click the steps in the drum grid and add a few chords or notes. Your loop plays over and over.',
    icon: <BeatIcon />,
  },
  {
    title: 'Ask the co-producer',
    text: 'It looks at your song and suggests what to add next, with up to three ideas and a plain reason for each.',
    icon: <AskIcon />,
  },
  {
    title: 'Preview and accept',
    text: 'Listen to an idea before you choose it. Accept the one you like and it joins your song.',
    icon: <PreviewIcon />,
  },
  {
    title: 'Refine it',
    text: 'Ask for a small change or edit the notes yourself. Your choices are remembered for next time.',
    icon: <RefineIcon />,
  },
];

export function HowItWorks() {
  return (
    <TimelineSection
      id="how-heading"
      eyebrow="Four steps"
      title="How it works"
      entries={HOW_IT_WORKS.map((s, i) => ({ ...s, number: i + 1 }))}
    />
  );
}
