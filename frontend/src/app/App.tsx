import { ConfigErrorScreen } from '../auth/ConfigErrorScreen';
import { GuestBanner } from '../auth/GuestBanner';
import { PrivacyNotice } from '../auth/PrivacyNotice';
import { SignIn } from '../auth/SignIn';
import { SignOutButton } from '../auth/SignOutButton';
import { isSupabaseConfigured } from '../auth/supabaseClient';
import { UNAVAILABLE_MESSAGE } from '../auth/authMessages';
import { useSession } from '../auth/useSession';
import { StudioLayout } from '../features/studio/StudioLayout';
import { TrackList } from '../features/tracks/TrackList';

function GatedApp() {
  const { session, status, isAnonymous } = useSession();

  if (status === 'loading') return <p role="status">Loading...</p>;
  if (!session) {
    return <SignIn unavailableNotice={status === 'unavailable' ? UNAVAILABLE_MESSAGE : undefined} />;
  }
  return (
    <>
      <div className="account-bar">
        <SignOutButton />
        <PrivacyNotice />
      </div>
      {isAnonymous && <GuestBanner />}
      <StudioLayout trackList={<TrackList />} />
    </>
  );
}

export function App() {
  if (!isSupabaseConfigured()) return <ConfigErrorScreen />;
  return <GatedApp />;
}
