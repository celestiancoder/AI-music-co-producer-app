// Task 10.3: drum grid (Req 2.1, 2.2, 2.3, 2.8).
import { act, fireEvent, render, screen } from '@testing-library/react';
import { Profiler, createRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const engine = vi.hoisted(() => ({
  isPlaying: vi.fn(() => false),
  getPositionTicks: vi.fn(() => 0),
}));
const clock = vi.hoisted(() => {
  const listeners = new Set<(ticks: number, playing: boolean) => void>();
  return {
    listeners,
    subscribe: vi.fn((l: (ticks: number, playing: boolean) => void) => {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    }),
    emit: (ticks: number, playing: boolean) => listeners.forEach((l) => l(ticks, playing)),
  };
});
vi.mock('../../audio/audioRuntime', () => ({ getAudioRuntime: () => ({ engine, clock }) }));
vi.mock('../../store/actions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../store/actions')>();
  return { ...actual, toggleStep: vi.fn(actual.toggleStep) };
});

import { newProject, toggleStep } from '../../store/actions';
import { getState } from '../../store/projectStore';
import { uiStore } from '../../store/uiStore';
import { DrumGrid, PLAYING_CLASS, type DrumGridHandle } from './DrumGrid';

const drums = () => getState().doc.tracks.find((t) => t.type === 'drums')!;

beforeEach(() => {
  newProject();
  uiStore.getState().reset();
  uiStore.getState().selectTrack(drums().id);
  engine.isPlaying.mockReturnValue(false);
  engine.getPositionTicks.mockReturnValue(0);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('DrumGrid', () => {
  it('renders 4 lanes x 16 steps with stable names', () => {
    render(<DrumGrid />);
    expect(screen.getAllByRole('group')).toHaveLength(4);
    expect(screen.getAllByRole('button')).toHaveLength(64);
    expect(screen.getByLabelText('Kick step 3')).toBeTruthy();
    expect(screen.getByLabelText('Open hi-hat step 16')).toBeTruthy();
  });

  it('toggles through the store and updates the active class (Req 2.2)', () => {
    render(<DrumGrid />);
    const cell = screen.getByLabelText('Snare step 5');
    expect(cell.className).not.toContain('drum-cell--active');
    fireEvent.click(cell);
    expect(drums().drumPattern!.steps.snare[4]).toBe(true);
    expect(screen.getByLabelText('Snare step 5').className).toContain('drum-cell--active');
    fireEvent.click(cell);
    expect(drums().drumPattern!.steps.snare[4]).toBe(false);
    expect(cell.className).not.toContain('drum-cell--active');
  });

  it('setCurrentStep toggles classes without a React re-render (Req 2.3)', () => {
    const ref = createRef<DrumGridHandle>();
    const onRender = vi.fn();
    render(
      <Profiler id="grid" onRender={onRender}>
        <DrumGrid ref={ref} />
      </Profiler>,
    );
    const before = onRender.mock.calls.length;
    ref.current!.setCurrentStep(2);
    expect(screen.getByLabelText('Kick step 3').classList.contains(PLAYING_CLASS)).toBe(true);
    expect(screen.getByLabelText('Open hi-hat step 3').classList.contains(PLAYING_CLASS)).toBe(true);
    ref.current!.setCurrentStep(3);
    expect(screen.getByLabelText('Kick step 3').classList.contains(PLAYING_CLASS)).toBe(false);
    expect(screen.getByLabelText('Kick step 4').classList.contains(PLAYING_CLASS)).toBe(true);
    ref.current!.setCurrentStep(null);
    expect(document.querySelectorAll(`.${PLAYING_CLASS}`)).toHaveLength(0);
    expect(onRender.mock.calls.length).toBe(before);
  });

  it('follows the shared clock while playing and clears when stopped', () => {
    render(<DrumGrid />);
    expect(clock.subscribe).toHaveBeenCalledTimes(1);
    act(() => clock.emit(120 * 5 + 10, true)); // step index 5
    expect(screen.getByLabelText('Kick step 6').classList.contains(PLAYING_CLASS)).toBe(true);
    act(() => clock.emit(0, false));
    expect(document.querySelectorAll('.' + PLAYING_CLASS)).toHaveLength(0);
  });
  it('runs no rAF loop of its own and unsubscribes from the clock on unmount', () => {
    const raf = vi.fn(() => 42);
    vi.stubGlobal('requestAnimationFrame', raf);
    const { unmount } = render(<DrumGrid />);
    expect(raf).not.toHaveBeenCalled();
    expect(clock.listeners.size).toBe(1);
    unmount();
    expect(clock.listeners.size).toBe(0);
  });
  it('shows an error indication when the toggle is rejected (Req 2.8)', () => {
    vi.mocked(toggleStep).mockReturnValueOnce({ ok: false, error: { code: 'x', message: 'no' } });
    render(<DrumGrid />);
    fireEvent.click(screen.getByLabelText('Kick step 1'));
    expect(screen.getByRole('alert').textContent).toBe('Could not change that step');
    expect(screen.getByLabelText('Kick step 1').className).not.toContain('drum-cell--active');
  });
});
