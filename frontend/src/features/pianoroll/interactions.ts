// Piano roll interaction state machine: idle -> pressing -> dragging -> commit.
// It reads pointer positions (canvas CSS pixels) and turns each gesture into exactly one store action,
// sent on pointer-up. While dragging, only a local preview changes; the Project_Store is untouched.
// Selection lives in uiStore. Notes and the viewport are read through getters, never copied.
import { clamp, gridTicks, moveNote, resizeNote as snapResize, snapDown } from '../../domain/snap';
import type { ActionResult, Note } from '../../domain/types';
import { validateVelocity } from '../../domain/validation';
import { addNote, deleteNotes, moveNotes, resizeNote, setVelocity } from '../../store/actions';
import { uiStore } from '../../store/uiStore';
import { hitTest } from './hit';
import { MAX_PITCH, type Viewport } from './render';

export const DEFAULT_VELOCITY = 100;
/** Pointer travel (px) before a press becomes a drag. */
export const DRAG_THRESHOLD_PX = 3;

/** Where a note would land if the drag ended now. Drawn as a ghost by the piano roll. */
export interface PreviewNote {
  id: string;
  startTick: number;
  durationTick: number;
  pitch: number;
}

export type InteractionPhase = 'idle' | 'pressing' | 'dragging';

export interface InteractionDeps {
  /** Track being edited, or null when none. */
  getTrackId(): string | null;
  /** Notes of that track. */
  getNotes(): readonly Note[];
  getViewport(): Viewport;
  /** Called when the phase or the preview changes, so the owner can repaint. */
  onChange?(): void;
  /** Pointer pressed on a note, or on empty grid with the draw tool (Req 3.9). Starts a preview sound. */
  onPreview?(pitch: number): void;
  /** Pointer released or the gesture was cancelled (Req 3.10). Ends the preview sound. */
  onPreviewEnd?(): void;
}

type Press =
  | { kind: 'empty'; x: number; y: number; tick: number; pitch: number }
  | { kind: 'note'; part: 'body' | 'resize'; note: Note; x: number; y: number };

export interface Interactions {
  readonly phase: InteractionPhase;
  getPreview(): readonly PreviewNote[];
  pointerDown(x: number, y: number): void;
  pointerMove(x: number, y: number): void;
  /** Commits the gesture. Returns the store result, or null when nothing was committed. */
  pointerUp(x: number, y: number): ActionResult | null;
  /** Drops the gesture without touching the store. */
  cancel(): void;
  /** Delete or Backspace removes the selected notes. Returns true when the key was handled. */
  keyDown(key: string): boolean;
  /** Sets the velocity of the selected notes. An invalid value keeps the old one and returns an error. */
  enterVelocity(value: unknown): ActionResult;
}

const rowAt = (y: number, vp: Viewport): number => Math.floor(y / vp.rowHeight + vp.scrollRow);

export function createInteractions(deps: InteractionDeps): Interactions {
  let phase: InteractionPhase = 'idle';
  let press: Press | null = null;
  let preview: PreviewNote[] = [];
  let previewing = false;

  const endPreview = (): void => {
    if (!previewing) return;
    previewing = false;
    deps.onPreviewEnd?.();
  };

  const setState = (next: InteractionPhase, nextPreview: PreviewNote[]): void => {
    phase = next;
    preview = nextPreview;
    if (next === 'idle') press = null;
    deps.onChange?.();
  };

  const selectedNotes = (): Note[] => {
    const ids = new Set(uiStore.getState().selectedNoteIds);
    return deps.getNotes().filter((n) => ids.has(n.id));
  };

  /** Move offsets for the pressed note, limited so every selected note stays inside 0 tick and pitch 0..127. */
  const moveDelta = (primary: Note, group: readonly Note[], x: number, y: number) => {
    const vp = deps.getViewport();
    const g = gridTicks(uiStore.getState().gridDivision);
    const dxTicks = (x - press!.x) / vp.pxPerTick;
    const dRows = rowAt(y, vp) - rowAt(press!.y, vp);
    const target = moveNote(primary, dxTicks, dRows, g);
    const minStart = Math.min(...group.map((n) => n.startTick));
    const minPitch = Math.min(...group.map((n) => n.pitch));
    const maxPitch = Math.max(...group.map((n) => n.pitch));
    return {
      dTick: Math.max(target.startTick - primary.startTick, -minStart),
      dPitch: clamp(target.pitch - primary.pitch, -minPitch, MAX_PITCH - maxPitch),
    };
  };

  const computePreview = (x: number, y: number): PreviewNote[] => {
    if (!press || press.kind !== 'note') return [];
    const vp = deps.getViewport();
    const g = gridTicks(uiStore.getState().gridDivision);
    const primary = press.note;
    if (press.part === 'resize') {
      const { durationTick } = snapResize(primary, (x - press.x) / vp.pxPerTick, g);
      return [{ id: primary.id, startTick: primary.startTick, pitch: primary.pitch, durationTick }];
    }
    const group = selectedNotes();
    const { dTick, dPitch } = moveDelta(primary, group, x, y);
    return group.map((n) => ({
      id: n.id,
      startTick: n.startTick + dTick,
      pitch: n.pitch + dPitch,
      durationTick: n.durationTick,
    }));
  };

  return {
    get phase() {
      return phase;
    },
    getPreview: () => preview,

    pointerDown(x, y) {
      if (phase !== 'idle' || deps.getTrackId() === null) return;
      const hit = hitTest(deps.getNotes(), deps.getViewport(), x, y);
      const ui = uiStore.getState();
      if (hit.kind === 'outside') return;
      if (hit.kind === 'note') {
        if (!ui.selectedNoteIds.includes(hit.note.id)) ui.setSelectedNoteIds([hit.note.id]);
        press = { kind: 'note', part: hit.part, note: hit.note, x, y };
      } else {
        ui.clearNoteSelection();
        press = { kind: 'empty', x, y, tick: hit.tick, pitch: hit.pitch };
      }
      setState('pressing', []);
      if (hit.kind === 'note' || ui.tool === 'draw') {
        previewing = true;
        deps.onPreview?.(hit.kind === 'note' ? hit.note.pitch : hit.pitch);
      }
    },

    pointerMove(x, y) {
      if (!press || phase === 'idle' || press.kind !== 'note') return;
      if (phase === 'pressing' && Math.hypot(x - press.x, y - press.y) < DRAG_THRESHOLD_PX) return;
      setState('dragging', computePreview(x, y));
    },

    pointerUp(x, y) {
      const current = press;
      endPreview();
      const trackId = deps.getTrackId();
      if (!current || phase === 'idle' || trackId === null) {
        setState('idle', []);
        return null;
      }
      const wasDragging = phase === 'dragging';
      const finalPreview = wasDragging ? computePreview(x, y) : [];
      setState('idle', []);

      if (current.kind === 'empty') {
        if (uiStore.getState().tool !== 'draw') return null;
        const g = gridTicks(uiStore.getState().gridDivision);
        return addNote(trackId, {
          pitch: current.pitch,
          startTick: snapDown(current.tick, g),
          durationTick: g,
          velocity: DEFAULT_VELOCITY,
        });
      }
      if (!wasDragging) return null; // a plain click on a note only selects it

      if (current.part === 'resize') {
        const next = finalPreview[0];
        if (!next || next.durationTick === current.note.durationTick) return null;
        return resizeNote(trackId, current.note.id, next.durationTick);
      }
      const lead = finalPreview.find((p) => p.id === current.note.id);
      if (!lead) return null;
      const dTick = lead.startTick - current.note.startTick;
      const dPitch = lead.pitch - current.note.pitch;
      if (dTick === 0 && dPitch === 0) return null;
      return moveNotes(
        trackId,
        finalPreview.map((p) => p.id),
        dTick,
        dPitch,
      );
    },

    cancel() {
      endPreview();
      setState('idle', []);
    },

    keyDown(key) {
      if (key !== 'Delete' && key !== 'Backspace') return false;
      const trackId = deps.getTrackId();
      const ids = selectedNotes().map((n) => n.id);
      if (trackId === null || ids.length === 0) return false;
      const result = deleteNotes(trackId, ids);
      if (result.ok) uiStore.getState().clearNoteSelection();
      return true;
    },

    enterVelocity(value) {
      const error = validateVelocity(value);
      if (error) return { ok: false, error };
      const trackId = deps.getTrackId();
      const ids = selectedNotes().map((n) => n.id);
      if (trackId === null || ids.length === 0) {
        return { ok: false, error: { code: 'no_selection', message: 'Select a note first.' } };
      }
      return setVelocity(trackId, ids, value as number);
    },
  };
}
