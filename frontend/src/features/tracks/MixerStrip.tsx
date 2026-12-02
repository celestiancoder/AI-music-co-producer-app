// Per-Track mixer strip: volume, Mute, Solo (Req 5.8, 5.9, 5.10, 15.1).
// Changes go through named store actions. Mute is a flag, so it never touches the stored volume.
import type { Track } from '../../domain/types';
import { setMute, setSolo, setVolume } from '../../store/actions';
import { useProjectStore } from '../../store/projectStore';
import { selectAudibleTrackIds } from '../../store/selectors';

export function MixerStrip({ track }: { track: Track }) {
  // Derive the audible ids from the document so the hint matches what the Audio_Engine plays.
  const audible = useProjectStore((s) => selectAudibleTrackIds(s).includes(track.id));
  const { volume, mute, solo } = track.mixer;
  const anySolo = useProjectStore((s) => s.doc.tracks.some((t) => t.mixer.solo));
  const silencedBySolo = anySolo && !solo && !audible && !mute;
  const cls = silencedBySolo ? 'mixer-strip silenced' : 'mixer-strip';

  return (
    <div className={cls} data-silenced-by-solo={silencedBySolo}>
      <input
        type="range"
        className="mixer-volume"
        min={0}
        max={1}
        step={0.01}
        value={volume}
        aria-label={`Volume of ${track.name}`}
        onChange={(e) => setVolume(track.id, Number(e.target.value))}
      />
      <button
        type="button"
        className="mixer-toggle mixer-mute"
        aria-pressed={mute}
        aria-label={`Mute ${track.name}`}
        onClick={() => setMute(track.id, !mute)}
      >
        M
      </button>
      <button
        type="button"
        className="mixer-toggle mixer-solo"
        aria-pressed={solo}
        aria-label={`Solo ${track.name}`}
        onClick={() => setSolo(track.id, !solo)}
      >
        S
      </button>
      {silencedBySolo && <span className="mixer-hint">silenced by solo</span>}
    </div>
  );
}
