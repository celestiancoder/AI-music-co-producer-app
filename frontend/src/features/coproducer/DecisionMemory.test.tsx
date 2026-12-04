// Task 39.3: "Your past choices" shows a loading state, an empty state, and Retry after a failed
// load (Req 11.8, 15.5). DecisionMemory is presentational, so no network is involved.
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { DecisionMemory, LOADING_CHOICES_MESSAGE } from './DecisionMemory';

const open = () => fireEvent.click(screen.getByRole('button', { name: /Your past choices/ }));

describe('DecisionMemory loading states (task 39.3)', () => {
  it('shows a live loading status while the list has not arrived', () => {
    render(<DecisionMemory records={null} error={null} onClear={vi.fn()} onRetry={vi.fn()} />);
    open();
    expect(screen.getByRole('status')).toHaveTextContent(LOADING_CHOICES_MESSAGE);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows the empty state with a zero count', () => {
    render(<DecisionMemory records={[]} error={null} onClear={vi.fn()} />);
    open();
    expect(screen.getByText('0 records')).toBeInTheDocument();
    expect(screen.getByText('No past choices yet')).toBeInTheDocument();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('offers Retry when the list could not be loaded', () => {
    const onRetry = vi.fn();
    render(
      <DecisionMemory records={null} error="Your past choices could not be loaded." onClear={vi.fn()} onRetry={onRetry} />,
    );
    open();
    expect(screen.getByRole('alert')).toHaveTextContent('could not be loaded');
    expect(screen.queryByRole('status')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
