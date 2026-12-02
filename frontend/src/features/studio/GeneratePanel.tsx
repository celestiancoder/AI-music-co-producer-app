// Generation panel: chords and bassline from the current key, scale and loop length (Req 6.2, 6.5, 6.6, 6.9, 6.12).
// Generated notes are ordinary notes inserted with the `insertGenerated` action (one undo step).
import { useState } from 'react';
import type { NoteDraft, Track } from '../../domain/types';
import { insertGenerated } from '../../store/actions';
import { getState } from '../../store/projectStore';
import { uiStore } from '../../store/uiStore';
import { generateBassline, regenerateBassline } from '../../theory/bass';
import { generateProgression, regenerateProgression } from '../../theory/progression';
import { Modal } from '../../ui/Modal';

type Kind = 'chords' | 'bass';

interface Generation {
  kind: Kind;
  seed: number;
  variant?: number;
}

interface Pending {
  gen: Generation;
  trackId: string;
  trackName: string;
  notes: NoteDraft[];
}

const LABEL: Record<Kind, string> = { chords: 'chords', bass: 'bassline' };
const FAILURE = 'Could not generate notes. Your tracks were not changed.';

function generate(kind: Kind, seed: number, variant: number | undefined, chordsTrack: Track | undefined): NoteDraft[] {
  const { key, scale, loop } = getState().doc.settings;
  if (kind === 'chords') {
    return generateProgression({ key, scale, bars: loop.bars, seed, ...(variant === undefined ? {} : { variant }) });
  }
  return generateBassline({
    key,
    scale,
    bars: loop.bars,
    seed,
    chords: chordsTrack?.notes ?? [],
    ...(variant === undefined ? {} : { variant }),
  });
}

interface Props {
  /** Tests inject a seed. The default comes from the clock. */
  initialSeed?: number;
}

export function GeneratePanel({ initialSeed }: Props) {
  const [seed] = useState(() => initialSeed ?? Date.now() % 0x7fffffff);
  const [last, setLast] = useState<Generation | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const finish = (p: Pending, mode: 'replace' | 'add') => {
    const result = insertGenerated(p.trackId, p.notes, mode);
    setPending(null);
    if (!result.ok) {
      setMessage(null);
      setError(`${FAILURE} ${result.error.message}`);
      return;
    }
    setLast(p.gen);
    setError(null);
    uiStore.getState().selectTrack(p.trackId);
    setMessage(`Added ${LABEL[p.gen.kind]} to "${p.trackName}". You can edit the notes.`);
  };

  const start = (gen: Generation) => {
    setMessage(null);
    setError(null);
    const { doc } = getState();
    const target = doc.tracks.find((t) => t.type === gen.kind);
    if (!target) {
      setError(`There is no ${gen.kind} track. Add one first.`);
      return;
    }
    if (doc.settings.loop.bars < 1) {
      setError('The loop is empty, so there is nothing to generate. Set a loop length first.');
      return;
    }
    let notes: NoteDraft[];
    try {
      notes = generate(gen.kind, gen.seed, gen.variant, doc.tracks.find((t) => t.type === 'chords'));
    } catch {
      setError(FAILURE);
      return;
    }
    if (notes.length === 0) {
      setError(FAILURE);
      return;
    }
    const p: Pending = { gen, trackId: target.id, trackName: target.name, notes };
    if (target.notes.length > 0) setPending(p);
    else finish(p, 'add');
  };

  const regenerate = () => {
    if (!last) return;
    const { scale } = getState().doc.settings;
    const next = last.kind === 'chords' ? regenerateProgression(last, scale) : regenerateBassline(last);
    start({ kind: last.kind, seed: next.seed, variant: next.variant });
  };

  return (
    <section className="generate-panel" aria-label="Generate">
      <h2>Generate</h2>
      <div className="generate-buttons">
        <button type="button" onClick={() => start({ kind: 'chords', seed })}>
          Generate chords
        </button>
        <button type="button" onClick={() => start({ kind: 'bass', seed })}>
          Generate bassline
        </button>
        <button type="button" disabled={!last} onClick={regenerate}>
          Regenerate
        </button>
      </div>
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
      {message && <p role="status">{message}</p>}
      {pending && (
        <Modal role="alertdialog" labelledBy="generate-dialog-title" onEscape={() => setPending(null)}>
          <h2 id="generate-dialog-title">"{pending.trackName}" already has notes</h2>
          <p>Replace them with the new {LABEL[pending.gen.kind]}, or add the new notes to them?</p>
          <div className="modal-actions">
            <button type="button" onClick={() => finish(pending, 'replace')}>
              Replace
            </button>
            <button type="button" onClick={() => finish(pending, 'add')}>
              Add
            </button>
            <button type="button" autoFocus onClick={() => setPending(null)}>
              Cancel
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}
