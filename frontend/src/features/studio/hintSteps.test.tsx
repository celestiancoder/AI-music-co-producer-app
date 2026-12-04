import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { HINT_STEPS, NOTES_EXPLANATION_STEP } from './hintSteps';
import { HintSteps } from './HintStepsList';

describe('hint steps (Req 15.2, 15.10)', () => {
  it('has at most 4 steps, each 1 to 100 characters', () => {
    expect(HINT_STEPS.length).toBeGreaterThan(0);
    expect(HINT_STEPS.length).toBeLessThanOrEqual(4);
    for (const step of HINT_STEPS) {
      expect(step.length).toBeGreaterThanOrEqual(1);
      expect(step.length).toBeLessThanOrEqual(100);
    }
  });

  it('explains that coloured blocks are notes', () => {
    expect(HINT_STEPS).toContain(NOTES_EXPLANATION_STEP);
    expect(NOTES_EXPLANATION_STEP).toMatch(/blocks are notes/i);
    expect(NOTES_EXPLANATION_STEP).toMatch(/higher/i);
    expect(NOTES_EXPLANATION_STEP).toMatch(/left to right is time/i);
  });

  it('uses no jargon', () => {
    for (const step of HINT_STEPS) {
      expect(step).not.toMatch(/\b(midi|ticks?|ppq|quantize)\b/i);
    }
  });

  it('renders every step as text and calls onDismiss', () => {
    const onDismiss = vi.fn();
    render(<HintSteps onDismiss={onDismiss} />);
    for (const step of HINT_STEPS) expect(screen.getByText(step)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});
