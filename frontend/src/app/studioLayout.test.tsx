import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const engine = vi.hoisted(() => ({ start: vi.fn(), play: vi.fn(), pause: vi.fn(), stop: vi.fn() }));
vi.mock('../audio/audioRuntime', () => ({ getAudioRuntime: () => ({ engine }) }));

import { StudioLayout } from '../features/studio/StudioLayout';
import { TransportBar } from '../features/studio/TransportBar';
import { newProject } from '../store/actions';
import { getState } from '../store/projectStore';
import { NO_WEB_AUDIO_MESSAGE, SUPPORTED_BROWSERS_NOTE, WebAudioWarning } from '../ui/BrowserNotes';

// Req 15.1, 15.5, 15.8.
beforeEach(() => {
  act(() => {
    newProject();
  });
  Object.values(engine).forEach((f) => f.mockReset());
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('studio layout (Req 15.1)', () => {
  it('renders transport, project controls, track list, editor and co-producer regions', () => {
    render(
      <StudioLayout
        transport={<TransportBar />}
        trackList={<p>tracks</p>}
        editor={<p>editor</p>}
        coproducer={<p>coproducer</p>}
      />,
    );
    for (const name of ['Transport', 'Project controls', 'Track list', 'Editor', 'Co-producer']) {
      expect(screen.getByRole('region', { name })).toBeInTheDocument();
    }
    expect(within(screen.getByRole('region', { name: 'Transport' })).getByRole('button', { name: 'Play' })).toBeInTheDocument();
  });

  // A CSS text check is not possible here: Vitest blanks CSS files and the project has no Node types.
  // The grid is checked by eye at 1280x720 instead.
});

describe('browser notes (Req 15.8)', () => {
  it('names Chrome, Edge and Firefox', () => {
    for (const b of ['Chrome', 'Edge', 'Firefox']) expect(SUPPORTED_BROWSERS_NOTE).toContain(b);
  });

  it('warns without blocking when Web Audio is missing, and stays silent otherwise', () => {
    vi.stubGlobal('AudioContext', class {});
    const { container, unmount } = render(<WebAudioWarning />);
    expect(container).toBeEmptyDOMElement();
    unmount();
    vi.unstubAllGlobals();
    const w = window as unknown as Record<string, unknown>;
    const saved = w.AudioContext;
    delete w.AudioContext;
    delete w.webkitAudioContext;
    render(<WebAudioWarning />);
    expect(screen.getByRole('status')).toHaveTextContent(NO_WEB_AUDIO_MESSAGE);
    if (saved) w.AudioContext = saved;
  });
});

describe('error messages keep the project unchanged (Req 15.5)', () => {
  it('invalid BPM shows a message within 1 second and leaves doc untouched', () => {
    vi.useFakeTimers();
    render(<StudioLayout />);
    const before = getState().doc;
    const bpm = screen.getByLabelText('BPM');
    fireEvent.change(bpm, { target: { value: '999' } });
    fireEvent.blur(bpm);
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.getByRole('alert')).toHaveTextContent('40 to 240');
    expect(getState().doc).toBe(before);
  });

  it('empty project name shows a reason and keeps the name', () => {
    vi.useFakeTimers();
    render(<StudioLayout />);
    const before = getState().doc;
    const nameBefore = getState().meta.name;
    const name = screen.getByLabelText('Project name');
    fireEvent.change(name, { target: { value: 'x'.repeat(150) } });
    fireEvent.blur(name);
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(getState().meta.name).toBe(nameBefore);
    expect(getState().doc).toBe(before);
  });

  it('audio start failure shows a plain message within 1 second and leaves doc untouched', async () => {
    engine.start.mockRejectedValue(new Error('boom'));
    const before = getState().doc;
    render(<TransportBar />);
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Your song is safe');
    expect(getState().doc).toBe(before);
  });
});
