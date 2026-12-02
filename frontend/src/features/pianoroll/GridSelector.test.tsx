// Req 3.9: grid division selector.
import { fireEvent, render, screen } from '@testing-library/react';
import { act } from 'react';
import { uiStore } from '../../store/uiStore';
import { GridSelector } from './GridSelector';

beforeEach(() => {
  act(() => uiStore.getState().reset());
});

describe('GridSelector', () => {
  it('defaults to 1/16', () => {
    render(<GridSelector />);
    expect(uiStore.getState().gridDivision).toBe('1/16');
    expect(screen.getByRole('button', { name: '1/16' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('writes 1/4 and 1/8 to uiStore and shows the selection', () => {
    render(<GridSelector />);
    fireEvent.click(screen.getByRole('button', { name: '1/4' }));
    expect(uiStore.getState().gridDivision).toBe('1/4');
    expect(screen.getByRole('button', { name: '1/4' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: '1/8' }));
    expect(uiStore.getState().gridDivision).toBe('1/8');
  });
});
