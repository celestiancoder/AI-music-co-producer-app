import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StorageAdapter } from '../../api/storageAdapter';
import { HomeFooter } from './HomeFooter';
import { HomePage } from './HomePage';

beforeEach(() => {
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe() {}
      disconnect() {}
      unobserve() {}
    },
  );
  // jsdom has no canvas, so the BeatBars effect simply does nothing here.
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('HomeFooter', () => {
  it('shows its headings, the privacy notice and the bottom line', () => {
    render(<HomeFooter onOpenStudio={() => {}} onOpenDemo={() => {}} />);
    expect(screen.getByRole('contentinfo')).toBeInTheDocument();
    for (const name of ['Product', 'Help', 'Privacy']) {
      expect(screen.getByRole('heading', { name })).toBeInTheDocument();
    }
    expect(screen.getByText('Privacy notice')).toBeInTheDocument();
    expect(screen.getByText(/© 2026 Loopmate/)).toBeInTheDocument();
    expect(screen.getByText('Made with Kiro')).toBeInTheDocument();
  });
});

describe('Home page buttons', () => {
  it('give every home button the glow class', () => {
    const adapter = { list: () => Promise.resolve({ items: [] }) } as unknown as StorageAdapter;
    render(
      <HomePage
        adapter={adapter}
        userId="u1"
        onOpenStudio={() => {}}
        onOpenDemo={() => {}}
        onOpenProject={() => {}}
        openingId={null}
        notice={null}
      />,
    );
    const buttons = screen.getAllByRole('button');
    expect(buttons.length).toBeGreaterThanOrEqual(5);
    for (const b of buttons) expect(b, b.textContent ?? '').toHaveClass('glow-btn');
  });
});
