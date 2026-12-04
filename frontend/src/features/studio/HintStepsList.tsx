import { HINT_STEPS } from './hintSteps';

interface HintStepsProps {
  /** Called when the user presses "Got it". Showing and remembering is handled by the caller. */
  onDismiss: () => void;
}

/** Presentational first-time hint card (Req 15.2, 15.3). Text only, never HTML. */
export function HintSteps({ onDismiss }: HintStepsProps) {
  return (
    <section className="hint-steps" aria-label="Getting started">
      <h2>How to get started</h2>
      <ol>
        {HINT_STEPS.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      <button type="button" onClick={onDismiss}>
        Got it
      </button>
    </section>
  );
}
