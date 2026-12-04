import { fireEvent, render, screen, within } from '@testing-library/react';
import { act } from 'react';
import { addNote, addTrack, newProject } from '../../store/actions';
import { getState } from '../../store/projectStore';
import { uiStore } from '../../store/uiStore';
import { TrackList } from './TrackList';

beforeEach(() => {
  act(() => {
    newProject();
    uiStore.getState().reset();
  });
});

describe('TrackList', () => {
  it('shows the 16-track limit message and keeps the tracks (Req 4.2)', () => {
    act(() => {
      while (getState().doc.tracks.length < 16) addTrack('lead');
    });
    render(<TrackList />);
    fireEvent.click(screen.getByRole('button', { name: 'Add track' }));
    expect(screen.getByRole('alert')).toHaveTextContent('A project can have at most 16 tracks.');
    expect(getState().doc.tracks).toHaveLength(16);
  });

  it('asks for confirmation naming the track, and cancel keeps track and notes (Req 4.7, 4.9)', () => {
    const melody = getState().doc.tracks.find((t) => t.type === 'melody')!;
    act(() => {
      addNote(melody.id, { pitch: 60, startTick: 0, durationTick: 480, velocity: 100 });
    });
    render(<TrackList />);
    fireEvent.click(screen.getByRole('button', { name: `Delete track ${melody.name}` }));
    expect(screen.getByRole('dialog')).toHaveTextContent(melody.name);
    expect(getState().doc.tracks).toHaveLength(4);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    const kept = getState().doc.tracks.find((t) => t.id === melody.id)!;
    expect(kept.notes).toHaveLength(1);
  });

  it('renders the delete dialog in a modal portal on document.body, outside the track list', () => {
    const first = getState().doc.tracks[0]!;
    const { container } = render(<TrackList />);
    fireEvent.click(screen.getByRole('button', { name: `Delete track ${first.name}` }));
    const dialog = screen.getByRole('dialog');
    expect(container.contains(dialog)).toBe(false);
    expect(dialog.closest('.modal-backdrop')?.parentElement).toBe(document.body);
  });

  it('closes the delete dialog on Escape and focuses Cancel', () => {
    const first = getState().doc.tracks[0]!;
    render(<TrackList />);
    fireEvent.click(screen.getByRole('button', { name: `Delete track ${first.name}` }));
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('confirming removes the track and selects another (Req 4.8)', () => {
    render(<TrackList />);
    const [first, second] = getState().doc.tracks;
    act(() => uiStore.getState().selectTrack(first!.id));
    fireEvent.click(screen.getByRole('button', { name: `Delete track ${first!.name}` }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(getState().doc.tracks.some((t) => t.id === first!.id)).toBe(false);
    expect(uiStore.getState().selectedTrackId).toBe(second!.id);
  });

  it('rejects an empty or too-long name, keeps the old one, shows 1 to 50 (Req 4.6)', () => {
    render(<TrackList />);
    const track = getState().doc.tracks[0]!;
    const input = screen.getByLabelText(`Name of track ${track.name}`);
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.blur(input);
    expect(screen.getByRole('alert')).toHaveTextContent('1 to 50');
    expect(getState().doc.tracks[0]!.name).toBe(track.name);
    expect(screen.getByLabelText(`Name of track ${track.name}`)).toHaveValue(track.name);
    const again = screen.getByLabelText(`Name of track ${track.name}`);
    fireEvent.change(again, { target: { value: 'x'.repeat(51) } });
    fireEvent.blur(again);
    expect(getState().doc.tracks[0]!.name).toBe(track.name);
  });

  it('confirming deletion removes the track, its row and its notes; other tracks keep theirs (Req 4.8)', () => {
    const melody = getState().doc.tracks.find((t) => t.type === 'melody')!;
    const bass = getState().doc.tracks.find((t) => t.type === 'bass')!;
    act(() => {
      addNote(melody.id, { pitch: 60, startTick: 0, durationTick: 480, velocity: 100 });
      addNote(melody.id, { pitch: 64, startTick: 480, durationTick: 480, velocity: 100 });
      addNote(bass.id, { pitch: 36, startTick: 0, durationTick: 960, velocity: 90 });
    });
    const others = getState().doc.tracks.filter((t) => t.id !== melody.id);
    render(<TrackList />);
    fireEvent.click(screen.getByRole('button', { name: `Delete track ${melody.name}` }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(getState().doc.tracks).toEqual(others);
    expect(screen.queryByRole('button', { name: `Select track ${melody.name}` })).toBeNull();
  });

  it('Cancel and Escape both leave the project document and version unchanged (Req 4.9)', () => {
    const melody = getState().doc.tracks.find((t) => t.type === 'melody')!;
    act(() => {
      addNote(melody.id, { pitch: 60, startTick: 0, durationTick: 480, velocity: 100 });
    });
    const before = getState();
    render(<TrackList />);
    const openConfirm = () => fireEvent.click(screen.getByRole('button', { name: `Delete track ${melody.name}` }));

    openConfirm();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    expect(getState().doc).toBe(before.doc);

    openConfirm();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(getState().doc).toBe(before.doc);
    expect(getState().meta.version).toBe(before.meta.version);
    expect(screen.getByRole('button', { name: `Select track ${melody.name}` })).toBeInTheDocument();
  });

  it('selecting a track updates uiStore (Req 4.4)', () => {
    render(<TrackList />);
    const second = getState().doc.tracks[1]!;
    fireEvent.click(screen.getByRole('button', { name: `Select track ${second.name}` }));
    expect(uiStore.getState().selectedTrackId).toBe(second.id);
  });
});
