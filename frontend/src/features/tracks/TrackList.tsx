// Track list: add, rename, delete (with confirmation) and select Tracks (Req 4.1 to 4.9).
// Every change goes through a named store action. Selection lives in uiStore (not persisted).
// Each row's `track-row-extras` area holds the MixerStrip (volume, mute, solo).
import { useEffect, useId, useState, type KeyboardEvent } from 'react';
import type { ActionResult, Track, TrackType } from '../../domain/types';
import { TRACK_NAME_MAX } from '../../domain/validation';
import { addTrack, deleteTrack, renameTrack } from '../../store/actions';
import { getState, useProjectStore } from '../../store/projectStore';
import { uiStore, useUiStore } from '../../store/uiStore';
import { Modal } from '../../ui/Modal';
import { MixerStrip } from './MixerStrip';
import './tracks.css';

const TYPE_OPTIONS: ReadonlyArray<{ value: TrackType; label: string }> = [
  { value: 'drums', label: 'Drums' },
  { value: 'bass', label: 'Bass' },
  { value: 'chords', label: 'Chords' },
  { value: 'melody', label: 'Melody' },
  { value: 'lead', label: 'Lead' },
];

const NAME_LENGTH_MESSAGE = `Track name must be 1 to ${TRACK_NAME_MAX} characters.`;

function TrackName({ track, onError, error }: { track: Track; error: string | null; onError: (m: string | null) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    setDraft(null); // fall back to the stored name, so a rejected rename keeps the old one
    if (draft === track.name) return;
    const result: ActionResult = renameTrack(track.id, draft);
    onError(result.ok ? null : NAME_LENGTH_MESSAGE);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') commit();
    if (e.key === 'Escape') setDraft(null);
  };
  return (
    <>
      <input
        className="track-name"
        aria-label={`Name of track ${track.name}`}
        value={draft ?? track.name}
        aria-invalid={error !== null}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={onKeyDown}
      />
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

function ConfirmDelete({ track, onConfirm, onCancel }: { track: Track; onConfirm: () => void; onCancel: () => void }) {
  const titleId = useId();
  return (
    <Modal labelledBy={titleId} onEscape={onCancel}>
      <p id={titleId}>
        Delete track “{track.name}” and all of its notes? You can undo this.
      </p>
      <div className="dialog-actions">
        <button type="button" onClick={onCancel} autoFocus>
          Cancel
        </button>
        <button type="button" className="btn-danger" onClick={onConfirm}>
          Delete
        </button>
      </div>
    </Modal>
  );
}

export function TrackList() {
  const tracks = useProjectStore((s) => s.doc.tracks);
  const selectedId = useUiStore((s) => s.selectedTrackId);
  const [newType, setNewType] = useState<TrackType>('melody');
  const [addError, setAddError] = useState<string | null>(null);
  const [nameErrors, setNameErrors] = useState<Record<string, string | null>>({});
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<Track | null>(null);
  const typeId = useId();

  // Keep a valid selection: first Track when nothing (or a removed Track) is selected.
  useEffect(() => {
    if (!tracks.some((t) => t.id === selectedId)) {
      uiStore.getState().selectTrack(tracks[0]?.id ?? null);
    }
  }, [tracks, selectedId]);

  const onAdd = () => {
    const result = addTrack(newType);
    setAddError(result.ok ? null : result.error.message);
    if (result.ok) {
      const added = getState().doc.tracks.at(-1); // addTrack appends
      if (added) uiStore.getState().selectTrack(added.id);
    }
  };

  const confirmDelete = () => {
    if (!pendingDelete) return;
    const index = tracks.findIndex((t) => t.id === pendingDelete.id);
    const result = deleteTrack(pendingDelete.id);
    setPendingDelete(null);
    if (!result.ok) {
      setDeleteError(result.error.message);
      return;
    }
    setDeleteError(null);
    if (selectedId === pendingDelete.id) {
      const remaining = tracks.filter((t) => t.id !== pendingDelete.id);
      uiStore.getState().selectTrack(remaining[Math.min(index, remaining.length - 1)]?.id ?? null);
    }
  };

  return (
    <div className="track-list">
      <div className="track-add">
        <label htmlFor={typeId}>New track type</label>
        <select id={typeId} value={newType} onChange={(e) => setNewType(e.target.value as TrackType)}>
          {TYPE_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <button type="button" onClick={onAdd}>
          Add track
        </button>
      </div>
      {addError && (
        <p className="field-error" role="alert">
          {addError}
        </p>
      )}
      {deleteError && (
        <p className="field-error" role="alert">
          {deleteError}
        </p>
      )}
      <ul className="track-rows">
        {tracks.map((track) => (
          <li key={track.id} className={track.id === selectedId ? 'track-row selected' : 'track-row'} data-layer={track.type}>
            <div className="track-row-main">
              <button
                type="button"
                className="track-select"
                aria-pressed={track.id === selectedId}
                aria-label={`Select track ${track.name}`}
                onClick={() => uiStore.getState().selectTrack(track.id)}
              >
                {track.type}
              </button>
              <TrackName
                track={track}
                error={nameErrors[track.id] ?? null}
                onError={(m) => setNameErrors((p) => ({ ...p, [track.id]: m }))}
              />
              <button
                type="button"
                className="btn-ghost track-delete"
                aria-label={`Delete track ${track.name}`}
                onClick={() => setPendingDelete(track)}
              >
                Delete
              </button>
            </div>
            <div className="track-row-extras" data-track-id={track.id}>
              <MixerStrip track={track} />
            </div>
          </li>
        ))}
      </ul>
      {pendingDelete && (
        <ConfirmDelete track={pendingDelete} onConfirm={confirmDelete} onCancel={() => setPendingDelete(null)} />
      )}
    </div>
  );
}
