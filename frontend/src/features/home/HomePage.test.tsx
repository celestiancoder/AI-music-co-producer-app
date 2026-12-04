import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { StorageAdapter } from '../../api/storageAdapter';
import { HomePage } from './HomePage';

describe('HomePage backdrop', () => {
  it('renders one hidden, fixed-in-place backdrop with a single canvas', () => {
    const adapter = { list: () => new Promise(() => {}) } as unknown as StorageAdapter;
    const { container } = render(
      <HomePage adapter={adapter} userId="u1" onOpenStudio={() => {}} onOpenDemo={() => {}} onOpenProject={() => {}} openingId={null} notice={null} />,
    );
    const backdrops = container.querySelectorAll('.home-backdrop');
    expect(backdrops).toHaveLength(1);
    expect(backdrops[0]).toHaveAttribute('aria-hidden', 'true');
    expect(backdrops[0]?.querySelectorAll('canvas.beat-bars')).toHaveLength(1);
    expect(container.querySelectorAll('.home-page .beat-bars')).toHaveLength(1);
  });
});
