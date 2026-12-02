import { fireEvent, render, screen } from '@testing-library/react';
import { act } from 'react';
import { newProject, addNote } from '../../store/actions';
import { getState } from '../../store/projectStore';
import { StudioLayout } from './StudioLayout';

beforeEach(() => {
  act(() => {
    newProject();
  });
});

describe('ProjectControls', () => {
  it('shows the new-project defaults (Req 1.1, 1.2)', () => {
    render(<StudioLayout />);
    expect(screen.getByLabelText('BPM')).toHaveValue('120');
    expect(screen.getByLabelText('Key')).toHaveValue('0');
    expect(screen.getByLabelText('Scale')).toHaveValue('major');
  });

  it('keeps the previous BPM and shows the 40 to 240 message for an invalid value (Req 1.4)', () => {
    render(<StudioLayout />);
    const bpm = screen.getByLabelText('BPM');
    fireEvent.change(bpm, { target: { value: '300' } });
    fireEvent.blur(bpm);
    expect(screen.getByRole('alert')).toHaveTextContent('40 to 240');
    expect(bpm).toHaveValue('120');
    expect(getState().doc.settings.bpm).toBe(120);
  });

  it('accepts a valid BPM and clears the error', () => {
    render(<StudioLayout />);
    const bpm = screen.getByLabelText('BPM');
    fireEvent.change(bpm, { target: { value: '300' } });
    fireEvent.blur(bpm);
    fireEvent.change(bpm, { target: { value: '90' } });
    fireEvent.blur(bpm);
    expect(getState().doc.settings.bpm).toBe(90);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('rejects an empty project name and keeps the old one (Req 1.8)', () => {
    render(<StudioLayout />);
    const name = screen.getByLabelText('Project name');
    fireEvent.change(name, { target: { value: '' } });
    fireEvent.blur(name);
    expect(screen.getByRole('alert')).toHaveTextContent('1 to 100');
    expect(name).toHaveValue('Untitled project');
  });

  it('changing key and scale leaves notes unchanged (Req 1.6)', () => {
    const trackId = getState().doc.tracks.find((t) => t.type === 'melody')!.id;
    act(() => {
      addNote(trackId, { pitch: 60, startTick: 0, durationTick: 480, velocity: 100 });
    });
    const before = getState().doc.tracks.map((t) => t.notes);
    render(<StudioLayout />);
    fireEvent.change(screen.getByLabelText('Key'), { target: { value: '7' } });
    fireEvent.change(screen.getByLabelText('Scale'), { target: { value: 'natural_minor' } });
    expect(getState().doc.settings.key).toBe(7);
    expect(getState().doc.settings.scale).toBe('natural_minor');
    expect(getState().doc.tracks.map((t) => t.notes)).toEqual(before);
  });

  it('sets the loop length from 1 to 8 bars (Req 5.6)', () => {
    render(<StudioLayout />);
    const loop = screen.getByLabelText('Loop length');
    expect(loop.querySelectorAll('option')).toHaveLength(8);
    fireEvent.change(loop, { target: { value: '8' } });
    expect(getState().doc.settings.loop.bars).toBe(8);
  });

  it('renders the named layout regions', () => {
    render(<StudioLayout />);
    for (const label of ['Transport', 'Track list', 'Editor', 'Co-producer', 'Project controls']) {
      expect(screen.getByRole('region', { name: label })).toBeInTheDocument();
    }
  });
});
