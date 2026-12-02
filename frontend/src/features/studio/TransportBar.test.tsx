import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const engine = vi.hoisted(() => ({
  start: vi.fn(),
  play: vi.fn(),
  pause: vi.fn(),
  stop: vi.fn(),
}));
vi.mock('../../audio/audioRuntime', () => ({ getAudioRuntime: () => ({ engine }) }));

import { TransportBar } from './TransportBar';

const btn = (name: string) => screen.getByRole('button', { name });

describe('TransportBar', () => {
  beforeEach(() => {
    Object.values(engine).forEach((f) => f.mockReset());
    engine.start.mockResolvedValue({ ok: true });
  });

  it('Play starts the engine, plays and highlights Play; Pause highlights Pause (Req 5.1)', async () => {
    render(<TransportBar />);
    fireEvent.click(btn('Play'));
    await waitFor(() => expect(btn('Play')).toHaveClass('active'));
    expect(engine.start).toHaveBeenCalledOnce();
    expect(engine.play).toHaveBeenCalledOnce();
    fireEvent.click(btn('Pause'));
    expect(engine.pause).toHaveBeenCalledOnce();
    expect(btn('Pause')).toHaveClass('active');
    expect(btn('Play')).not.toHaveClass('active');
    fireEvent.click(btn('Stop'));
    expect(engine.stop).toHaveBeenCalledOnce();
    expect(btn('Pause')).not.toHaveClass('active');
  });

  it('shows "Audio could not start" and does not play when start fails (Req 5.11)', async () => {
    engine.start.mockResolvedValue({ ok: false, reason: 'timeout', message: 'Audio could not start' });
    render(<TransportBar />);
    fireEvent.click(btn('Play'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Audio could not start');
    expect(engine.play).not.toHaveBeenCalled();
    expect(btn('Play')).not.toHaveClass('active');
  });

  it('Space toggles play and pause (Req 15.4)', async () => {
    render(<TransportBar />);
    fireEvent.keyDown(document.body, { code: 'Space' });
    await waitFor(() => expect(engine.play).toHaveBeenCalledOnce());
    fireEvent.keyDown(document.body, { code: 'Space' });
    expect(engine.pause).toHaveBeenCalledOnce();
  });

  it('Space is ignored while typing in an input, select or textarea', () => {
    render(
      <div>
        <TransportBar />
        <input aria-label="name" />
        <select aria-label="pick">
          <option>a</option>
        </select>
        <textarea aria-label="notes" />
      </div>,
    );
    for (const label of ['name', 'pick', 'notes']) {
      fireEvent.keyDown(screen.getByLabelText(label), { code: 'Space' });
    }
    expect(engine.start).not.toHaveBeenCalled();
    expect(engine.pause).not.toHaveBeenCalled();
  });
});
