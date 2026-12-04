// Co-producer panel (Req 8.1, 8.10 to 8.14, 9.9, 10.3, 10.4, 17.3 to 17.5).
// The request starts only when the user clicks "Ask the co-producer". Note edits, drum toggles and
// playback never call it (Req 8.12). The panel talks to the Backend_API through aiClient only
// (Req 8.13) and never waits on the network for playback or editing (Req 8.14).
import { useCallback, useEffect, useRef, useState } from 'react';
import { AiCancelledError, recommend } from '../../api/aiClient';
import { useSession } from '../../auth/useSession';
import { getAudioRuntime } from '../../audio/audioRuntime';
import { createDecision, newDecision } from '../../api/decisionsClient';
import { checkSuggestion } from '../../domain/suggestionChecks';
import type { AiRecommendResponse, NewDecision, Suggestion } from '../../domain/types';
import { applyCandidate } from '../../store/actions';
import { getState, useProjectStore } from '../../store/projectStore';
import { buildValidatedSnapshot } from '../../store/snapshot';
import { suggestionsStore, useSuggestionsStore } from '../../store/suggestionsStore';
import { uiStore } from '../../store/uiStore';
import { DataDisclosureDialog } from './DataDisclosureDialog';
import { DecisionMemory } from './DecisionMemory';
import { SuggestionList } from './SuggestionList';
import { useDecisions } from './useDecisions';
import { acceptConfirmation, describeAiFailure, layerWords, noticeText, providerLabel, rateLimitMessage } from './aiMessages';
import { isDisclosureConfirmed, rememberDisclosureConfirmed } from './disclosure';
import './coproducer.css';

interface Props {
  /** Saves the project (App passes the shared save controller). Used when the project has no id yet. */
  onSave(): void;
}

const CANNOT_ADD_MESSAGE = 'This idea could not be added safely.';
const AUDIO_UNAVAILABLE = 'Audio could not start, so the preview cannot play.';

const CONFIRMATION_MS = 6000;

export function CoProducerPanel({ onSave }: Props) {
  const { session } = useSession();
  const userId = session?.user?.id ?? null;
  const projectId = useProjectStore((s) => s.meta.projectId);
  const suggestions = useSuggestionsStore((s) => s.suggestions);
  const selectedId = useSuggestionsStore((s) => s.selectedId);
  const loading = useSuggestionsStore((s) => s.loading);

  const [justConfirmed, setJustConfirmed] = useState<string | null>(null);
  // Remembered per user id in localStorage; read each render so a sign-in as another user is honoured.
  const confirmed = (userId !== null && justConfirmed === userId) || isDisclosureConfirmed(userId);
  const [disclosureOpen, setDisclosureOpen] = useState(false);
  const [result, setResult] = useState<AiRecommendResponse | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [wait, setWait] = useState<number | null>(null);
  const [audioNote, setAudioNote] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<string | null>(null);
  const [acceptError, setAcceptError] = useState<string | null>(null);
  const [unsaved, setUnsaved] = useState<{ projectId: string; decision: NewDecision } | null>(null);
  const [memoryKey, setMemoryKey] = useState(0);
  const decisions = useDecisions(projectId, memoryKey);
  const abortRef = useRef<AbortController | null>(null);
  const previewedRef = useRef(false);

  // The confirmation text disappears after a few seconds. UI text only; it schedules no audio.
  useEffect(() => {
    if (confirmation === null) return;
    const id = setTimeout(() => setConfirmation(null), CONFIRMATION_MS);
    return () => clearTimeout(id);
  }, [confirmation]);

  // Seconds-until-allowed countdown. UI text only; it schedules no audio.
  useEffect(() => {
    if (wait === null || wait <= 0) return;
    const id = setInterval(() => setWait((w) => (w === null ? null : Math.max(0, w - 1))), 1000);
    return () => clearInterval(id);
  }, [wait === null || wait <= 0]); // eslint-disable-line react-hooks/exhaustive-deps -- restart only when the countdown starts or ends

  const stopPreview = useCallback(() => {
    if (previewedRef.current) {
      previewedRef.current = false;
      try {
        getAudioRuntime().engine.stopPreview();
      } catch {
        // The audio layer is not up, so there is nothing to stop.
      }
    }
    suggestionsStore.getState().clearSelection();
  }, []);

  // On unmount: abort any request and stop the preview.
  useEffect(
    () => () => {
      abortRef.current?.abort();
      abortRef.current = null;
      if (previewedRef.current) {
        previewedRef.current = false;
        try {
          getAudioRuntime().engine.stopPreview();
        } catch {
          // Nothing to stop.
        }
      }
      suggestionsStore.getState().clearSelection();
      suggestionsStore.getState().setLoading(false);
    },
    [],
  );

  const run = useCallback(async () => {
    const meta = getState().meta;
    if (meta.projectId === null) return;
    const built = buildValidatedSnapshot(getState().doc);
    if (!built.ok) {
      setFailure(built.error.message);
      setWait(null);
      return; // nothing is sent
    }
    const controller = new AbortController();
    abortRef.current = controller;
    const store = suggestionsStore.getState();
    store.setLoading(true);
    store.setError(null);
    setConfirmation(null);
    setFailure(null);
    setWait(null);
    try {
      const response = await recommend(meta.projectId, built.snapshot, { signal: controller.signal });
      if (abortRef.current !== controller) return;
      stopPreview();
      setResult(response);
      suggestionsStore.getState().setSuggestions(response.suggestions);
    } catch (e) {
      if (abortRef.current !== controller) return;
      // Cancel keeps the existing suggestions and the Project as they are (Req 8.10).
      if (e instanceof AiCancelledError || controller.signal.aborted) return;
      const f = describeAiFailure(e);
      setFailure(f.message);
      setWait(f.retryAfterSeconds);
      suggestionsStore.getState().setError(f.message);
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        suggestionsStore.getState().setLoading(false);
      }
    }
  }, [stopPreview]);

  const ask = () => {
    if (!confirmed) {
      setDisclosureOpen(true);
      return;
    }
    void run();
  };

  const confirmDisclosure = () => {
    rememberDisclosureConfirmed(userId);
    setJustConfirmed(userId);
    setDisclosureOpen(false);
    void run();
  };

  const cancel = () => {
    const c = abortRef.current;
    abortRef.current = null;
    c?.abort();
    suggestionsStore.getState().setLoading(false);
  };

  const audition = async (s: Suggestion) => {
    try {
      const { engine } = getAudioRuntime();
      const started = await engine.start();
      if (!started.ok) {
        setAudioNote(AUDIO_UNAVAILABLE);
        return;
      }
      setAudioNote(null);
      engine.startPreview(s); // replaces the previous preview
      previewedRef.current = true;
      suggestionsStore.getState().select(s.id);
    } catch {
      setAudioNote(AUDIO_UNAVAILABLE);
    }
  };

  // Saves a decision. A failed save never undoes the accepted notes (Req 11.1); it shows a retry notice.
  const saveDecision = async (pid: string, decision: NewDecision) => {
    try {
      await createDecision(pid, decision); // a 409 resolves as already saved
      setUnsaved((u) => (u?.decision.id === decision.id ? null : u));
    } catch {
      setUnsaved({ projectId: pid, decision });
    }
    setMemoryKey((k) => k + 1);
  };

  const retryDecision = async () => {
    if (unsaved) await saveDecision(unsaved.projectId, unsaved.decision);
  };

  const record = (s: Suggestion, outcome: 'accepted' | 'rejected') => {
    const pid = getState().meta.projectId;
    if (pid === null) return;
    const decision = newDecision({
      suggestionId: s.id,
      layer: s.layer,
      outcome,
      provider: s.provider,
      pattern: s.pattern,
      citedDecisionIds: s.citedDecisionIds,
      requestId: result?.requestId ?? null,
    });
    void saveDecision(pid, decision);
  };

  const removeSuggestion = (id: string) => {
    const store = suggestionsStore.getState();
    store.setSuggestions(store.suggestions.filter((x) => x.id !== id));
  };

  const accept = (s: Suggestion) => {
    stopPreview();
    setConfirmation(null);
    setAcceptError(null);
    if (checkSuggestion(s, getState().doc.settings.loop.bars).length > 0) {
      setAcceptError(CANNOT_ADD_MESSAGE);
      return;
    }
    const applied = applyCandidate(s); // one store action, one version step
    if (!applied.ok) {
      setAcceptError(CANNOT_ADD_MESSAGE);
      return;
    }
    removeSuggestion(s.id);
    // Selects the Track (the editor switches to it) and asks the Piano_Roll to scroll to the new notes.
    uiStore.getState().revealNotes(applied.trackId);
    const track = getState().doc.tracks.find((t) => t.id === applied.trackId);
    setConfirmation(acceptConfirmation(track?.name ?? 'the track', s.pattern.kind === 'drums'));
    record(s, 'accepted');
  };

  const reject = (s: Suggestion) => {
    stopPreview();
    setConfirmation(null);
    setAcceptError(null);
    removeSuggestion(s.id); // the Project is not touched (Req 8.6)
    record(s, 'rejected');
  };

  const waiting = wait !== null && wait > 0;
  const saveFirst = projectId === null;
  const askLabel = suggestions.length > 0 ? 'Ask again' : 'Ask the co-producer';

  return (
    <div className="coproducer-panel">
      <h2>Co-producer</h2>

      {saveFirst ? (
        <div>
          <p>Save the project first</p>
          <p>The co-producer needs a saved project to work with.</p>
          <button type="button" onClick={onSave}>
            Save
          </button>
        </div>
      ) : (
        <div>
          {!confirmed && <p>The AI helper is off until you read and accept the data notice.</p>}
          <button type="button" onClick={ask} disabled={loading}>
            {askLabel}
          </button>
          {loading && (
            <span role="status" className="coproducer-loading">
              Thinking about your song...{' '}
              <button type="button" onClick={cancel}>
                Cancel
              </button>
            </span>
          )}
        </div>
      )}

      {failure && (
        <p role="alert" className="coproducer-failure">
          {wait === null ? failure : waiting ? rateLimitMessage(wait) : 'You can ask again now.'}{' '}
          {!saveFirst && (
            <button type="button" onClick={ask} disabled={loading || waiting}>
              Retry
            </button>
          )}
        </p>
      )}

      {audioNote && <p role="alert">{audioNote}</p>}

      {result && (
        <div className="coproducer-result">
          <p>
            Idea source: <strong>{providerLabel(result.provider)}</strong>. Suggested layer:{' '}
            <strong>{layerWords(result.targetLayer)}</strong>.
          </p>
          {result.notices.map((n, i) => (
            <p key={`${n.code}-${i}`} role="status" className="coproducer-notice">
              {noticeText(n)}
            </p>
          ))}
        </div>
      )}

      {confirmation && (
        <p role="status" aria-live="polite">
          {confirmation}
        </p>
      )}
      {acceptError && <p role="alert">{acceptError}</p>}
      {unsaved && (
        <p role="alert" className="coproducer-notice">
          Your choice could not be saved to memory.{' '}
          <button type="button" onClick={() => void retryDecision()}>
            Retry
          </button>
        </p>
      )}

      <SuggestionList
        suggestions={suggestions}
        selectedId={selectedId}
        onAudition={(s) => void audition(s)}
        onStopPreview={stopPreview}
        onAccept={accept}
        onReject={reject}
        decisions={decisions.records ?? []}
      />

      {!saveFirst && projectId !== null && <DecisionMemory records={decisions.records} error={decisions.error} onClear={decisions.clear} />}

      {disclosureOpen && (
        <DataDisclosureDialog onConfirm={confirmDisclosure} onDismiss={() => setDisclosureOpen(false)} />
      )}
    </div>
  );
}
