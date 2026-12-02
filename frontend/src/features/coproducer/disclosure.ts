// First-use data disclosure memory (Req 17.3, 17.4). The confirmation is remembered in
// localStorage per user id, so a different account on the same browser sees the notice again.
// Storage can be blocked or full, so every access is guarded: failing closed means "not confirmed".

export const DISCLOSURE_KEY_PREFIX = 'coproducer.disclosure.confirmed.';

export const disclosureKey = (userId: string): string => `${DISCLOSURE_KEY_PREFIX}${userId}`;

export function isDisclosureConfirmed(userId: string | null): boolean {
  if (!userId) return false;
  try {
    return window.localStorage.getItem(disclosureKey(userId)) === '1';
  } catch {
    return false;
  }
}

export function rememberDisclosureConfirmed(userId: string | null): void {
  if (!userId) return;
  try {
    window.localStorage.setItem(disclosureKey(userId), '1');
  } catch {
    // Not stored: the notice will show again next time. Nothing else breaks.
  }
}
