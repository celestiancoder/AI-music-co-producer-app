// Profile menu in the top bar: avatar button and a small popover with who is signed in,
// the account type, the privacy notice and Sign out. Escape closes it and returns focus to the button.
import { useEffect, useId, useRef } from 'react';
import { PrivacyNotice } from '../auth/PrivacyNotice';
import { SignOutButton } from '../auth/SignOutButton';
import { UserIcon } from '../ui/Icons';

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  email: string | null;
  isAnonymous: boolean;
}

/** Up to two capital letters from an email, for the avatar circle. "jane.doe@x.co" gives "JD". */
export function initialsFor(email: string | null): string {
  const local = (email ?? '').split('@')[0] ?? '';
  const parts = local.split(/[^A-Za-z0-9]+/).filter(Boolean);
  if (parts.length === 0) return '?';
  const first = parts[0] ?? '';
  const letters = parts.length > 1 ? `${first[0] ?? ''}${parts[1]?.[0] ?? ''}` : first.slice(0, 2);
  return letters.toUpperCase();
}

export function ProfileMenu({ open, onOpenChange, email, isAnonymous }: Props) {
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const wasOpen = useRef(false);

  // Escape closes and puts focus back on the avatar button. A click outside just closes.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onOpenChange(false);
        triggerRef.current?.focus();
      }
    };
    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) onOpenChange(false);
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [open, onOpenChange]);

  // When the sidebar's Profile item opens the menu, move focus into it so keyboard users land there.
  useEffect(() => {
    if (open && !wasOpen.current && !rootRef.current?.contains(document.activeElement)) {
      rootRef.current?.querySelector<HTMLElement>('.profile-panel')?.focus();
    }
    wasOpen.current = open;
  }, [open]);

  const who = isAnonymous ? 'Guest' : (email ?? 'Signed in');

  return (
    <div className="profile-menu" ref={rootRef}>
      <button
        type="button"
        ref={triggerRef}
        className="profile-trigger"
        aria-label="Account menu"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => onOpenChange(!open)}
      >
        <span className="avatar" aria-hidden="true">
          {isAnonymous ? <UserIcon /> : initialsFor(email)}
        </span>
      </button>
      {open && (
        <div id={panelId} className="profile-panel" role="group" aria-label="Account" tabIndex={-1}>
          <div className="profile-who">
            <span className="avatar avatar-lg" aria-hidden="true">
              {isAnonymous ? <UserIcon /> : initialsFor(email)}
            </span>
            <div>
              <p className="profile-name">{who}</p>
              <p className="profile-type">Account type: {isAnonymous ? 'Guest' : 'Registered'}</p>
            </div>
          </div>
          <PrivacyNotice />
          <SignOutButton />
        </div>
      )}
    </div>
  );
}
