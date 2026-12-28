import { z } from 'zod';
import { keptValue } from '../shell/kept-value';
import { ACTIVITY, idleTooLong } from './idle-lock';
import { vaultStore } from './store';

/**
 * What a passphrase change sent from this browser came to, for as long as
 * the person may not know which passphrase opens their vault (#1323).
 * `changed` is kept until someone has seen it. `unknown`, its answer lost,
 * is kept until a passphrase opens the vault as the server holds it, or a
 * later change says: seeing it settles nothing.
 *
 * It outlives the vault it was sent on, so the locked screen says it. Kept
 * on the device, so a reload doesn't lose it and every tab knows, for the
 * account it was about. Neither passphrase is in it.
 */
export type PassphraseOutcome = 'changed' | 'unknown';
const Kept = z.object({
  accountId: z.string(),
  outcome: z.enum(['changed', 'unknown']),
  /** When, so a later one is told apart. */
  at: z.number(),
});
const kept = keptValue('wikistow.passphraseOutcome', Kept.nullable(), null);
const of = (value: z.infer<typeof Kept> | null, accountId: string | undefined) =>
  value && value.accountId === accountId ? value.outcome : null;

/** How long a lock waits for a write's answer. One that comes later is said on the locked screen then. */
const WRITE_AT_MOST_MS = 10_000;

// Writes on their way, and whether a lock waited for one: then the lock says
// what it came to, even where the form showed it for a moment first.
const writes = new Set<Promise<void>>();
let waited = false;
vaultStore.guardLock(async () => {
  if (writes.size === 0) return true;
  waited = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    Promise.all(writes),
    new Promise<void>((resolve) => (timer = setTimeout(resolve, WRITE_AT_MOST_MS))),
  ]);
  clearTimeout(timer);
  return true;
});

export const passphraseOutcome = {
  /** What is still to be said to `accountId`. */
  get: (accountId: string | undefined): PassphraseOutcome | null => of(kept.fresh(), accountId),
  /** As `get`, where a write still on its way can't be told either. */
  leaving: (accountId: string | undefined): PassphraseOutcome | null =>
    writes.size > 0 ? 'unknown' : passphraseOutcome.get(accountId),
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
  landed: (accountId: string, outcome: PassphraseOutcome) =>
    kept.set({ accountId, outcome, at: Date.now() }),
  /** The person used the app with it on screen. */
  seen() {
    if (kept.fresh()?.outcome === 'changed' && !waited) kept.set(null);
  },
  /** What opens the vault is known, or the person was told as they signed out. */
  settled() {
    waited = false;
    if (kept.fresh()) kept.set(null);
  },
  /** For an unlock about to begin: `settled` once it opened, unless a change landed meanwhile. */
  settling(): () => void {
    const before = kept.fresh()?.at;
    return () => {
      if (kept.fresh()?.at === before) passphraseOutcome.settled();
    };
  },
};

export const usePassphraseOutcome = (accountId: string | undefined) => of(kept.use(), accountId);

/**
 * Run `seen` at the first sign of someone using the app; answers how to
 * stop. Not one that comes after the idle lock's delay, which locks instead:
 * they were away until then.
 */
export function onceUsed(seen: () => void): () => void {
  const stop = new AbortController();
  for (const type of ACTIVITY) {
    window.addEventListener(
      type,
      () => {
        if (idleTooLong()) return;
        stop.abort();
        seen();
      },
      { capture: true, passive: true, signal: stop.signal },
    );
  }
  return () => stop.abort();
}
