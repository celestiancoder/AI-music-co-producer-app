import { AudioErrorBoundary } from './AudioErrorBoundary';
import { EditorPanel } from './EditorPanel';
import { ConfigErrorScreen } from '../auth/ConfigErrorScreen';
import { GuestBanner } from '../auth/GuestBanner';
import { PrivacyNotice } from '../auth/PrivacyNotice';
import { SignIn } from '../auth/SignIn';
import { SignOutButton } from '../auth/SignOutButton';
import { isSupabaseConfigured } from '../auth/supabaseClient';
import { UNAVAILABLE_MESSAGE } from '../auth/authMessages';
import { useSession } from '../auth/useSession';
import { CoProducerSlot } from '../features/coproducer/CoProducerSlot';
import { ProjectBar } from '../features/projects/ProjectBar';
import { getDefaultStorage } from '../features/projects/useSaveController';
import { StarterHint } from './StarterHint';
import { GeneratePanel } from '../features/studio/GeneratePanel';
import { StudioLayout } from '../features/studio/StudioLayout';
import { TrackList } from '../features/tracks/TrackList';
import { TransportBar } from '../features/studio/TransportBar';
import { WebAudioWarning } from '../ui/BrowserNotes';
import { initAudioRuntime } from '../audio/audioRuntime';
import { getState, subscribe } from '../store/projectStore';

// Give the audio layer read-only access to the store, once. No sound is created yet.
initAudioRuntime(getState, subscribe);

function GatedApp() {
  const { session, status, isAnonymous } = useSession();

  if (status === 'loading') return <p role="status">Loading...</p>;
  if (!session) {
    return <SignIn unavailableNotice={status === 'unavailable' ? UNAVAILABLE_MESSAGE : undefined} />;
  }
  return (
    <div className="app-shell">
      <div className="account-bar">
        <SignOutButton />
        <PrivacyNotice />
        <ProjectBar />
      </div>
      {isAnonymous && <GuestBanner />}
      <WebAudioWarning />
      <StarterHint userId={session.user.id} adapter={getDefaultStorage().adapter} controller={getDefaultStorage().controller} />
      <StudioLayout
        transport={
          <AudioErrorBoundary>
            <TransportBar />
          </AudioErrorBoundary>
        }
        trackList={
          <>
            <TrackList />
            <GeneratePanel />
          </>
        }
        editor={<EditorPanel />}
        coproducer={<CoProducerSlot onSave={() => void getDefaultStorage().controller.save()} />}
      />
    </div>
  );
}

export function App() {
  if (!isSupabaseConfigured()) return <ConfigErrorScreen />;
  return <GatedApp />;
}
