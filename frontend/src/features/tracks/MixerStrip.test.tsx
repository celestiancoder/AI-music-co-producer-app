import { fireEvent, render, screen } from '@testing-library/react';
import { act } from 'react';
import { newProject, setSolo, setVolume } from '../../store/actions';
import { getState } from '../../store/projectStore';
import { uiStore } from '../../store/uiStore';
import { TrackList } from './TrackList';

beforeEach(() => {
  act(() => {
    newProject();
    uiStore.getState().reset();
  });
});

const tracks = () => getState().doc.tracks;

describe('MixerStrip in TrackList (Req 5.8, 5.9, 5.10, 15.1)', () => {
  it('volume slider writes the stored volume and shows it (Req 5.8)', () => {
    render(<TrackList />);
    const t = tracks()[1]!;
    const slider = screen.getByLabelText(`Volume of ${t.name}`);
    expect(slider).toHaveValue(String(t.mixer.volume));
    fireEvent.change(slider, { target: { value: '0.35' } });
    expect(tracks()[1]!.mixer.volume).toBe(0.35);
    expect(screen.getByLabelText(`Volume of ${t.name}`)).toHaveValue('0.35');
  });

  it('mute toggles aria-pressed and leaves volume unchanged, unmute restores it (Req 5.9)', () => {
    render(<TrackList />);
    const t = tracks()[0]!;
    act(() => {
      setVolume(t.id, 0.42);
    });
    const btn = () => screen.getByRole('button', { name: `Mute ${t.name}` });
    expect(btn()).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(btn());
    expect(btn()).toHaveAttribute('aria-pressed', 'true');
    expect(tracks()[0]!.mixer.mute).toBe(true);
    expect(tracks()[0]!.mixer.volume).toBe(0.42);
    fireEvent.click(btn());
    expect(tracks()[0]!.mixer.mute).toBe(false);
    expect(tracks()[0]!.mixer.volume).toBe(0.42);
  });

  it('solo toggles aria-pressed and the stored flag (Req 5.10)', () => {
    render(<TrackList />);
    const t = tracks()[2]!;
    const btn = () => screen.getByRole('button', { name: `Solo ${t.name}` });
    fireEvent.click(btn());
    expect(btn()).toHaveAttribute('aria-pressed', 'true');
    expect(tracks()[2]!.mixer.solo).toBe(true);
    fireEvent.click(btn());
    expect(tracks()[2]!.mixer.solo).toBe(false);
  });

  it('shows "silenced by solo" only on Tracks silenced by another Track\'s solo (Req 5.10)', () => {
    render(<TrackList />);
    expect(screen.queryByText('silenced by solo')).toBeNull();
    act(() => {
      setSolo(tracks()[0]!.id, true);
    });
    expect(screen.getAllByText('silenced by solo')).toHaveLength(tracks().length - 1);
    const rows = document.querySelectorAll('.track-row-extras');
    expect(rows[0]!.querySelector('.mixer-hint')).toBeNull();
    expect(rows[1]!.querySelector('.mixer-hint')).not.toBeNull();
    act(() => {
      setSolo(tracks()[0]!.id, false);
    });
    expect(screen.queryByText('silenced by solo')).toBeNull();
  });
});
