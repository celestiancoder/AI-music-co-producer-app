// Pattern_Thumbnail component (Req 8.17, 8.18, 8.20, 8.21).
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { CandidatePattern, DrumLane, Layer, NoteDraft } from '../../domain/types';
import { PatternThumbnail } from './PatternThumbnail';
import { LAYER_COLOURS, describePattern } from './thumbnailGeometry';

const note = (pitch: number, startTick: number): NoteDraft => ({
  pitch,
  startTick,
  durationTick: 240,
  velocity: 90,
});
const notes = (list: NoteDraft[]): CandidatePattern => ({ kind: 'notes', notes: list });
const drums = (steps: Partial<Record<DrumLane, number[]>>): CandidatePattern => ({
  kind: 'drums',
  stepCount: 16,
  steps: { kick: [], snare: [], closed_hat: [], open_hat: [], ...steps },
});

describe('PatternThumbnail', () => {
  it('draws one data-mark rect per note', () => {
    const p = notes([note(40, 0), note(43, 480), note(47, 960), note(40, 1920)]);
    const { container } = render(<PatternThumbnail pattern={p} layer="bass" loopBars={2} />);
    expect(container.querySelectorAll('rect[data-mark]').length).toBe(4);
  });

  it('draws one data-mark rect per active step, not per inactive cell', () => {
    const p = drums({ kick: [0, 4, 8, 12], snare: [4, 12], closed_hat: [2] });
    const { container } = render(<PatternThumbnail pattern={p} layer="drums" loopBars={1} />);
    expect(container.querySelectorAll('rect[data-mark]').length).toBe(7);
    expect(container.querySelectorAll('rect').length).toBeGreaterThan(7);
  });

  it('has an img role with aria-label and title equal to describePattern', () => {
    const p = notes([note(60, 0), note(64, 480)]);
    const { getByRole, container } = render(<PatternThumbnail pattern={p} layer="melody" loopBars={4} />);
    const text = describePattern('melody', p, 4);
    expect(getByRole('img').getAttribute('aria-label')).toBe(text);
    expect(container.querySelector('title')?.textContent).toBe(text);
  });

  it('colours marks by layer', () => {
    const layers: Layer[] = ['bass', 'chords', 'melody'];
    for (const layer of layers) {
      const { container, unmount } = render(
        <PatternThumbnail pattern={notes([note(60, 0)])} layer={layer} loopBars={1} />,
      );
      expect(container.querySelector('rect[data-mark]')?.getAttribute('fill')).toBe(LAYER_COLOURS[layer]);
      unmount();
    }
    const { container } = render(<PatternThumbnail pattern={drums({ kick: [0] })} layer="drums" loopBars={1} />);
    expect(container.querySelector('rect[data-mark]')?.getAttribute('fill')).toBe(LAYER_COLOURS.drums);
  });

  it('draws no text other than the description', () => {
    const p = notes([note(60, 0), note(64, 480)]);
    const { container } = render(<PatternThumbnail pattern={p} layer="chords" loopBars={2} />);
    expect(container.querySelectorAll('text').length).toBe(0);
    expect(container.textContent).toBe(describePattern('chords', p, 2));
  });

  it('uses the default 240 x 64 size and accepts a custom size', () => {
    const p = notes([note(60, 0)]);
    const a = render(<PatternThumbnail pattern={p} layer="bass" loopBars={1} />);
    expect(a.container.querySelector('svg')?.getAttribute('viewBox')).toBe('0 0 240 64');
    const b = render(<PatternThumbnail pattern={p} layer="bass" loopBars={1} size={{ width: 120, height: 32 }} />);
    expect(b.container.querySelector('svg')?.getAttribute('viewBox')).toBe('0 0 120 32');
  });
});
