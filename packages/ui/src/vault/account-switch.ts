import { useSyncExternalStore } from 'react';
import { vaultStore } from './store';

// Whose the last answer of who is signed in was, in this tab.
let last: string | null = null;
let lost = false;
const listeners = new Set<() => void>();

function setLost(next: boolean) {
  lost = next;
  for (const listener of listeners) listener();
}

/**
 * Told whose session the browser holds, at each `/api/me` answer before
 * anything takes it, and as another tab signs in. Once it is someone else's
 * than before, the vault locks, and any still opening doesn't open: what is
 * typed in it can't be saved any more, as its requests go with the new
 * person's session (#1709). So nothing is asked, but it is said, if anything
 * was unsaved (`useTypingLost`).
 *
 * The unlock kept for the next load stays: it may be the new person's own,
 * from the tab they signed in with. The one before's opens nothing for them,
 * and goes as it is looked at (`rememberedInTab`).
 */
export function signedInAs(accountId: string): void {
  const before = last;
  last = accountId;
  if (before === null || before === accountId) return;
  if (vaultStore.unsaved()) setLost(true);
  vaultStore.lock({ forget: false });
}

/** Whether typing was lost as someone else signed in, until `typingLostSeen`. */
export const useTypingLost = (): boolean =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => lost,
  );

export const typingLostSeen = () => setLost(false);
