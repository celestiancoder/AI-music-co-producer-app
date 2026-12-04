// Browser support notes (Req 15.8). Both are non-blocking: editing and saving work without sound.
export const SUPPORTED_BROWSERS_NOTE =
  'Works best in the latest desktop Chrome, Edge or Firefox, on a screen at least 1280 by 720.';
export const NO_WEB_AUDIO_MESSAGE =
  'This browser cannot play sound. You can still edit and save your song. Try the latest Chrome, Edge or Firefox to hear it.';

export function SupportedBrowsersNote() {
  return <p className="browser-note">{SUPPORTED_BROWSERS_NOTE}</p>;
}

export function hasWebAudio(): boolean {
  return typeof window !== 'undefined' && ('AudioContext' in window || 'webkitAudioContext' in window);
}

/** Shows a warning only when Web Audio is missing. */
export function WebAudioWarning() {
  if (hasWebAudio()) return null;
  return (
    <p role="status" className="guest-banner">
      {NO_WEB_AUDIO_MESSAGE}
    </p>
  );
}
