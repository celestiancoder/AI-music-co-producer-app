// Req 3.2 to 3.8. Synthetic pointer events against the real Project_Store.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { addNote, newProject } from '../../store/actions';
import { getHistory } from '../../store/history';
import { getState } from '../../store/projectStore';
import { uiStore } from '../../store/uiStore';
import { hitTest } from './hit';
import { createInteractions, type Interactions } from './interactions';
import { pitchToY, tickToX, type Viewport } from './render';

// 0.1 px per tick: a 1/16 step (120 ticks) is 12 px. 10 px per pitch row.
const vp: Viewport = {
  width: 2000,
  height: 1280,
  scrollTick: 0,
  scrollRow: 0,
  pxPerTick: 0.1,
  rowHeight: 10,
  key: 0,
  scale: 'major',
};

let trackId: string;
let roll: Interactions;
const notes = () => getState().doc.tracks.find((t) => t.id === trackId)!.notes;
const yOf = (pitch: number) => pitchToY(pitch, vp) + 5; // middle of the row
const xOf = (tick: number) => tickToX(tick, vp);

beforeEach(() => {
  newProject();
  uiStore.getState().reset();
  trackId = getState().doc.tracks.find((t) => t.type === 'bass')!.id;
  uiStore.getState().selectTrack(trackId);
  roll = createInteractions({ getTrackId: () => trackId, getNotes: notes, getViewport: () => vp });
});

const seed = (pitch: number, startTick: number, durationTick = 480) => {
  addNote(trackId, { pitch, startTick, durationTick, velocity: 100 });
  return notes()[notes().length - 1]!;
};

/** Press at (x0, y0), move through (x1, y1) in several steps, release. */
const drag = (x0: number, y0: number, x1: number, y1: number) => {
  roll.pointerDown(x0, y0);
  for (let i = 1; i <= 5; i++) roll.pointerMove(x0 + ((x1 - x0) * i) / 5, y0 + ((y1 - y0) * i) / 5);
  return roll.pointerUp(x1, y1);
};

describe('hitTest', () => {
  it('tells note body, resize handle and empty cell apart', () => {
    const n = seed(60, 480); // x 48..96
    expect(hitTest(notes(), vp, 60, yOf(60))).toMatchObject({ kind: 'note', part: 'body' });
    expect(hitTest(notes(), vp, 93, yOf(60))).toMatchObject({ kind: 'note', part: 'resize' });
    expect(hitTest(notes(), vp, 60, yOf(61))).toMatchObject({ kind: 'empty', pitch: 61 });
    expect(hitTest(notes(), vp, 60, yOf(60))).toMatchObject({ note: { id: n.id } });
    expect(hitTest(notes(), vp, -1, 10).kind).toBe('outside');
  });

  it('picks the newest note when notes overlap', () => {
    seed(60, 0);
    const top = seed(60, 0);
    expect(hitTest(notes(), vp, 10, yOf(60))).toMatchObject({ note: { id: top.id } });
  });
});

describe('click preview (Req 3.9, 3.10)', () => {
  const withPreview = () => {
    const onPreview = vi.fn();
    const onPreviewEnd = vi.fn();
    roll = createInteractions({
      getTrackId: () => trackId,
      getNotes: notes,
      getViewport: () => vp,
      onPreview,
      onPreviewEnd,
    });
    return { onPreview, onPreviewEnd };
  };

  it('previews the pitch of a pressed note and ends on release', () => {
    seed(60, 480);
    const { onPreview, onPreviewEnd } = withPreview();
    roll.pointerDown(60, yOf(60));
    expect(onPreview).toHaveBeenCalledWith(60);
    expect(onPreviewEnd).not.toHaveBeenCalled();
    roll.pointerUp(60, yOf(60));
    expect(onPreviewEnd).toHaveBeenCalledOnce();
  });

  it('previews a newly drawn note, and not with the select tool', () => {
    const { onPreview, onPreviewEnd } = withPreview();
    roll.pointerDown(xOf(250), yOf(64));
    expect(onPreview).toHaveBeenCalledWith(64);
    roll.pointerUp(xOf(250), yOf(64));
    expect(onPreviewEnd).toHaveBeenCalledOnce();
    uiStore.getState().setTool('select');
    roll.pointerDown(xOf(250), yOf(65));
    expect(onPreview).toHaveBeenCalledTimes(1);
    roll.pointerUp(xOf(250), yOf(65));
    expect(onPreviewEnd).toHaveBeenCalledOnce();
  });
});

describe('draw (Req 3.2)', () => {
  it('adds one note snapped down, one grid long, velocity 100', () => {
    const result = (roll.pointerDown(xOf(250), yOf(64)), roll.pointerUp(xOf(250), yOf(64)));
    expect(result).toEqual({ ok: true });
    expect(notes()).toHaveLength(1);
    expect(notes()[0]).toMatchObject({ pitch: 64, startTick: 240, durationTick: 120, velocity: 100 });
    expect(getHistory()).toHaveLength(1);
  });

  it('uses the selected grid division', () => {
    uiStore.getState().setGridDivision('1/4');
    roll.pointerDown(xOf(700), yOf(50));
    roll.pointerUp(xOf(700), yOf(50));
    expect(notes()[0]).toMatchObject({ startTick: 480, durationTick: 480 });
  });
});

describe('move (Req 3.3, 3.4)', () => {
  it('snaps to the nearest division and changes pitch with one store action', () => {
    const n = seed(60, 480);
    const before = getHistory().length;
    const result = drag(xOf(500), yOf(60), xOf(500) + 30 /* 300 ticks */, yOf(60) - 20 /* 2 rows up */);
    expect(result).toEqual({ ok: true });
    expect(notes()[0]).toMatchObject({ id: n.id, startTick: 840, pitch: 62 });
    expect(getHistory().length).toBe(before + 1);
  });

  it('does not touch the store while dragging, and exposes a preview', () => {
    seed(60, 480);
    const doc = getState().doc;
    roll.pointerDown(xOf(500), yOf(60));
    roll.pointerMove(xOf(500) + 60, yOf(60));
    expect(roll.phase).toBe('dragging');
    expect(getState().doc).toBe(doc);
    expect(roll.getPreview()[0]).toMatchObject({ startTick: 1080, pitch: 60 });
    roll.pointerUp(xOf(500) + 60, yOf(60));
    expect(roll.phase).toBe('idle');
    expect(roll.getPreview()).toEqual([]);
  });

  it('clamps at tick 0', () => {
    seed(60, 120);
    expect(drag(xOf(130), yOf(60), xOf(130) - 100, yOf(60))).toEqual({ ok: true });
    expect(notes()[0]!.startTick).toBe(0);
  });

  it('clamps at pitch 127 and pitch 0', () => {
    seed(126, 0);
    drag(10, yOf(126), 10, yOf(126) - 100);
    expect(notes()[0]!.pitch).toBe(127);
    seed(1, 0);
    const low = notes()[1]!;
    drag(10, yOf(1), 10, yOf(1) + 100);
    expect(notes().find((n) => n.id === low.id)!.pitch).toBe(0);
  });

  it('a click without movement selects the note and commits nothing', () => {
    const n = seed(60, 480);
    roll.pointerDown(xOf(500), yOf(60));
    expect(roll.pointerUp(xOf(500), yOf(60))).toBeNull();
    expect(uiStore.getState().selectedNoteIds).toEqual([n.id]);
    expect(getHistory()).toHaveLength(1);
  });
});

describe('resize (Req 3.5)', () => {
  it('sets a whole multiple of the grid', () => {
    seed(60, 0); // 480 long, handle at x 42..48
    expect(drag(45, yOf(60), 45 + 20 /* +200 ticks */, yOf(60))).toEqual({ ok: true });
    expect(notes()[0]!.durationTick).toBe(720); // 680 rounds to 720
  });

  it('never goes below one division', () => {
    seed(60, 0);
    drag(45, yOf(60), 45 - 400, yOf(60));
    expect(notes()[0]!.durationTick).toBe(120);
  });
});

describe('delete (Req 3.6)', () => {
  it.each(['Delete', 'Backspace'])('%s removes the selected note', (key) => {
    const n = seed(60, 0);
    uiStore.getState().setSelectedNoteIds([n.id]);
    expect(roll.keyDown(key)).toBe(true);
    expect(notes()).toHaveLength(0);
    expect(uiStore.getState().selectedNoteIds).toEqual([]);
  });

  it('ignores other keys and an empty selection', () => {
    seed(60, 0);
    expect(roll.keyDown('a')).toBe(false);
    expect(roll.keyDown('Delete')).toBe(false);
    expect(notes()).toHaveLength(1);
  });
});

describe('velocity (Req 3.7, 3.8)', () => {
  it('stores a valid value', () => {
    const n = seed(60, 0);
    uiStore.getState().setSelectedNoteIds([n.id]);
    expect(roll.enterVelocity(1)).toEqual({ ok: true });
    expect(roll.enterVelocity(127)).toEqual({ ok: true });
    expect(notes()[0]!.velocity).toBe(127);
  });

  it.each([0, 128, -5, 64.5, Number.NaN, '90', null])('rejects %s and keeps the previous velocity', (bad) => {
    const n = seed(60, 0);
    uiStore.getState().setSelectedNoteIds([n.id]);
    const versionBefore = getState().meta.version;
    const result = roll.enterVelocity(bad);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toMatch(/1 to 127/);
    expect(notes()[0]!.velocity).toBe(100);
    expect(getState().meta.version).toBe(versionBefore);
  });
});

describe('cancel', () => {
  it('drops the gesture without a store change', () => {
    seed(60, 480);
    const onChange = vi.fn();
    roll = createInteractions({ getTrackId: () => trackId, getNotes: notes, getViewport: () => vp, onChange });
    const doc = getState().doc;
    roll.pointerDown(xOf(500), yOf(60));
    roll.pointerMove(xOf(500) + 60, yOf(60));
    roll.cancel();
    expect(roll.phase).toBe('idle');
    expect(getState().doc).toBe(doc);
    expect(onChange).toHaveBeenCalled();
  });
});
