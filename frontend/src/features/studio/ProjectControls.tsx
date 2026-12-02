// Project controls: name, BPM, key, scale, loop length (Req 1.1, 1.2, 1.4, 1.8, 5.6).
// Every change goes through a named store action. A rejected action shows an inline
// message with the allowed range and the field goes back to the previous value.
import { useId, useState, type KeyboardEvent } from 'react';
import type { ActionResult, PitchClass, ScaleId } from '../../domain/types';
import { BPM_MAX, BPM_MIN, PROJECT_NAME_MAX } from '../../domain/validation';
import {
  LOOP_BARS_MAX,
  LOOP_BARS_MIN,
  renameProject,
  setBpm,
  setKey,
  setLoopBars,
  setScale,
} from '../../store/actions';
import { useProjectStore } from '../../store/projectStore';

const KEY_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const LOOP_OPTIONS = Array.from({ length: LOOP_BARS_MAX - LOOP_BARS_MIN + 1 }, (_, i) => LOOP_BARS_MIN + i);

interface TextFieldProps {
  label: string;
  value: string;
  error: string | null;
  inputMode?: 'numeric';
  maxLength?: number;
  width?: string;
  onCommit: (raw: string) => void;
}

/** Text input that commits on blur or Enter and shows the draft only while editing. */
function CommitField({ label, value, error, inputMode, maxLength, width, onCommit }: TextFieldProps) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);

  const commit = () => {
    if (draft === null) return;
    setDraft(null); // always fall back to the stored value, so a rejected edit keeps the old one
    if (draft !== value) onCommit(draft);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') commit();
    if (e.key === 'Escape') setDraft(null);
  };

  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        value={draft ?? value}
        inputMode={inputMode}
        maxLength={maxLength}
        style={width ? { width } : undefined}
        aria-invalid={error !== null}
        aria-describedby={error ? `${id}-error` : undefined}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={onKeyDown}
      />
      {error && (
        <p id={`${id}-error`} className="field-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

export function ProjectControls() {
  const name = useProjectStore((s) => s.meta.name);
  const bpm = useProjectStore((s) => s.doc.settings.bpm);
  const key = useProjectStore((s) => s.doc.settings.key);
  const scale = useProjectStore((s) => s.doc.settings.scale);
  const bars = useProjectStore((s) => s.doc.settings.loop.bars);
  const [errors, setErrors] = useState<Record<string, string | null>>({});
  const keyId = useId();
  const scaleId = useId();
  const loopId = useId();

  const report = (field: string, result: ActionResult) =>
    setErrors((prev) => ({ ...prev, [field]: result.ok ? null : result.error.message }));

  const commitBpm = (raw: string) => {
    const text = raw.trim();
    // Number('') is 0 and Number('1e2') is 100, so accept plain digits only.
    if (!/^\d+$/.test(text)) {
      setErrors((p) => ({ ...p, bpm: `Tempo must be a whole number from ${BPM_MIN} to ${BPM_MAX}.` }));
      return;
    }
    report('bpm', setBpm(Number(text)));
  };

  return (
    <section className="project-controls" aria-label="Project controls">
      <CommitField
        label="Project name"
        value={name}
        maxLength={PROJECT_NAME_MAX * 2}
        width="14rem"
        error={errors.name ?? null}
        onCommit={(raw) => report('name', renameProject(raw))}
      />
      <CommitField
        label="BPM"
        value={String(bpm)}
        inputMode="numeric"
        width="4.5rem"
        error={errors.bpm ?? null}
        onCommit={commitBpm}
      />
      <div className="field">
        <label htmlFor={keyId}>Key</label>
        <select
          id={keyId}
          value={key}
          onChange={(e) => report('key', setKey(Number(e.target.value) as PitchClass))}
        >
          {KEY_NAMES.map((n, i) => (
            <option key={n} value={i}>
              {n}
            </option>
          ))}
        </select>
        {errors.key && <p className="field-error" role="alert">{errors.key}</p>}
      </div>
      <div className="field">
        <label htmlFor={scaleId}>Scale</label>
        <select
          id={scaleId}
          value={scale}
          onChange={(e) => report('scale', setScale(e.target.value as ScaleId))}
        >
          <option value="major">Major</option>
          <option value="natural_minor">Minor</option>
        </select>
        {errors.scale && <p className="field-error" role="alert">{errors.scale}</p>}
      </div>
      <div className="field">
        <label htmlFor={loopId}>Loop length</label>
        <select
          id={loopId}
          value={bars}
          onChange={(e) => report('loop', setLoopBars(Number(e.target.value)))}
        >
          {LOOP_OPTIONS.map((n) => (
            <option key={n} value={n}>
              {n} {n === 1 ? 'bar' : 'bars'}
            </option>
          ))}
        </select>
        {errors.loop && <p className="field-error" role="alert">{errors.loop}</p>}
      </div>
    </section>
  );
}
