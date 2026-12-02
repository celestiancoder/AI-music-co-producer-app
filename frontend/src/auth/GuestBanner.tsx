// Shown only to anonymous users (Req 21.17).
export function GuestBanner() {
  return (
    <div className="guest-banner" role="status">
      You are using the studio as a guest. Your projects are tied to this browser and can be lost.
      Sign up to keep them safe.
    </div>
  );
}
