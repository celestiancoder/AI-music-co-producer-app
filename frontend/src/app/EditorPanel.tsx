// Editor switch: drum grid for a drums Track, piano roll for every other Track type (Req 3.1, 4.4).
// Lives in app/ because features may not import each other's internals.
import { DrumGrid } from '../features/drums/DrumGrid';
import { PianoRoll } from '../features/pianoroll/PianoRoll';
import { useProjectStore } from '../store/projectStore';
import { useUiStore } from '../store/uiStore';

export function EditorPanel() {
  const trackId = useUiStore((s) => s.selectedTrackId);
  const type = useProjectStore((s) => s.doc.tracks.find((t) => t.id === trackId)?.type);

  if (!type) return <p className="slot-placeholder">Select a track to edit it.</p>;
  if (type === 'drums') return <DrumGrid />;
  return <PianoRoll />;
}
