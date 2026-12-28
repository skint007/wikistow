import { useSyncExternalStore } from 'react';
import { z } from 'zod';
import { ACTIVITY } from './idle-lock';
import { vaultStore } from './store';

/**
 * What a passphrase change sent from this tab came to, for as long as the
 * person may not know which passphrase opens their vault (#1323). `changed`
 * is kept until someone has seen it. `unknown`, its answer lost, is kept
 * until the vault is unlocked with a passphrase, or a later change says.
 *
 * It outlives the vault it was sent on, so the locked screen says it: in
 * `sessionStorage`, as the tab's unlock is, so a reload doesn't lose it, for
 * the account it was about. Neither passphrase is in it.
 */
export type PassphraseOutcome = 'changed' | 'unknown';
const KEY = 'wikistow.passphraseOutcome';
const Kept = z.object({ accountId: z.string(), outcome: z.enum(['changed', 'unknown']) });
type Kept = z.infer<typeof Kept>;

function read(): Kept | null {
  try {
    return Kept.parse(JSON.parse(sessionStorage.getItem(KEY) ?? 'null'));
  } catch {
    return null;
  }
}

let kept = typeof sessionStorage === 'undefined' ? null : read();
const listeners = new Set<() => void>();
function keep(next: Kept | null) {
  kept = next;
  try {
    if (next) sessionStorage.setItem(KEY, JSON.stringify(next));
    else sessionStorage.removeItem(KEY);
  } catch {
    // No storage: it is kept until a reload.
  }
  for (const listener of listeners) listener();
}

// Writes on their way, and whether a lock waited for one: then the lock says
// what it came to, even where the form showed it for a moment first.
const writes = new Set<Promise<void>>();
let waited = false;
vaultStore.guardLock(async () => {
  while (writes.size > 0) {
    waited = true;
    await Promise.all(writes);
  }
  return true;
});

export const passphraseOutcome = {
  /** What is still to be said to `accountId`. */
  get: (accountId: string | undefined): PassphraseOutcome | null =>
    kept && kept.accountId === accountId ? kept.outcome : null,
  /** A change's write goes now: a lock waits until the function returned is called. */
  writing(): () => void {
    waited = false;
    let end = () => {};
    const write = new Promise<void>((resolve) => (end = resolve));
    writes.add(write);
    return () => {
      writes.delete(write);
      end();
    };
  },
  /** What it came to. */
  landed: (accountId: string, outcome: PassphraseOutcome) => keep({ accountId, outcome }),
  /** The person used the app with it on screen. */
  seen() {
    if (kept?.outcome === 'changed' && !waited) keep(null);
  },
  /** They know which passphrase opens the vault: it just did, or they were told as they signed out. */
  settled() {
    waited = false;
    if (kept) keep(null);
  },
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
};

export const usePassphraseOutcome = (accountId: string | undefined) =>
  useSyncExternalStore(passphraseOutcome.subscribe, () => passphraseOutcome.get(accountId));

/** Run `seen` at the first sign of someone using the app; answers how to stop. */
export function onceUsed(seen: () => void): () => void {
  const stop = new AbortController();
  for (const type of ACTIVITY) {
    window.addEventListener(
      type,
      () => {
        stop.abort();
        seen();
      },
      { capture: true, passive: true, signal: stop.signal },
    );
  }
  return () => stop.abort();
}
