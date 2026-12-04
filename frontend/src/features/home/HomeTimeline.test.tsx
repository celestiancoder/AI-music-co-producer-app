import { act, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FeatureRow, FEATURES } from './FeatureRow';
import { HowItWorks, HOW_IT_WORKS } from './HowItWorks';

type Callback = (entries: Array<{ isIntersecting: boolean }>) => void;

function mockObserver() {
  const callbacks: Callback[] = [];
  class FakeObserver {
    constructor(cb: Callback) {
      callbacks.push(cb);
    }
    observe() {}
    disconnect() {}
    unobserve() {}
  }
  vi.stubGlobal('IntersectionObserver', FakeObserver);
  return callbacks;
}

function mockReducedMotion(reduce: boolean) {
  vi.stubGlobal(
    'matchMedia',
    (query: string) => ({ matches: reduce && query.includes('reduce'), media: query, addEventListener() {}, removeEventListener() {} }),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Home timelines', () => {
  it('renders the steps in order with their text', () => {
    render(<HowItWorks />);
    const items = within(screen.getByRole('list', { name: 'How it works' })).getAllByRole('listitem');
    expect(items).toHaveLength(HOW_IT_WORKS.length);
    HOW_IT_WORKS.forEach((step, i) => {
      expect(items[i]).toHaveTextContent(`${i + 1}. ${step.title}`);
      expect(items[i]).toHaveTextContent(step.text);
    });
    expect(items[0]).toHaveClass('tl-left');
    expect(items[1]).toHaveClass('tl-right');
  });

  it('renders the feature list with text', () => {
    render(<FeatureRow />);
    expect(screen.getByRole('heading', { name: 'What you get' })).toBeInTheDocument();
    for (const f of FEATURES) expect(screen.getByText(f.text)).toBeInTheDocument();
  });

  it('renders the section headings as h2 with an eyebrow', () => {
    render(
      <>
        <HowItWorks />
        <FeatureRow />
      </>,
    );
    expect(screen.getByRole('heading', { level: 2, name: 'How it works' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'What you get' })).toBeInTheDocument();
    expect(screen.getByText('Four steps')).toBeInTheDocument();
    expect(screen.getByText('Built in')).toBeInTheDocument();
  });

  it('reveals items only after the heading has revealed', () => {
    mockReducedMotion(false);
    const callbacks = mockObserver();
    render(<HowItWorks />);
    const heading = screen.getByRole('heading', { level: 2 }).parentElement!;
    const first = screen.getAllByRole('listitem')[0]!;
    // Child effects run first: callbacks[0..n-1] belong to the items, the last one to the heading.
    expect(heading).toHaveClass('reveal');
    expect(first).toHaveClass('reveal');
    act(() => callbacks[0]!([{ isIntersecting: true }]));
    expect(first).not.toHaveClass('is-revealed');
    act(() => callbacks[callbacks.length - 1]!([{ isIntersecting: true }]));
    expect(heading).toHaveClass('is-revealed');
    expect(first).toHaveClass('is-revealed');
    expect(screen.getAllByRole('listitem')[1]).not.toHaveClass('is-revealed');
  });

  it('lights a timeline item only once it is revealed', () => {
    mockReducedMotion(false);
    const callbacks = mockObserver();
    render(<HowItWorks />);
    const first = screen.getAllByRole('listitem')[0]!;
    expect(first).not.toHaveClass('tl-lit');
    act(() => callbacks[callbacks.length - 1]!([{ isIntersecting: true }]));
    act(() => callbacks[0]!([{ isIntersecting: true }]));
    expect(first).toHaveClass('tl-lit');
    expect(screen.getAllByRole('listitem')[1]).not.toHaveClass('tl-lit');
  });

  it('leaves content unarmed when reduced motion is requested', () => {
    mockReducedMotion(true);
    mockObserver();
    render(<HowItWorks />);
    expect(screen.getByRole('heading', { level: 2 }).parentElement).not.toHaveClass('reveal');
    for (const li of screen.getAllByRole('listitem')) expect(li).not.toHaveClass('reveal');
  });

  it('leaves content unarmed when IntersectionObserver is missing', () => {
    mockReducedMotion(false);
    vi.stubGlobal('IntersectionObserver', undefined);
    render(<HowItWorks />);
    expect(screen.getByRole('heading', { level: 2 }).parentElement).not.toHaveClass('reveal');
    for (const li of screen.getAllByRole('listitem')) expect(li).not.toHaveClass('reveal');
    expect(screen.getByText(HOW_IT_WORKS[0]!.text)).toBeVisible();
  });
});
