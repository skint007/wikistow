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

/**
 * How long a lock waits for a write's answer: less than a sign-out gives
 * each guard before it asks about lost edits (`SAVE_AT_MOST_MS`), as none
 * are. One that comes later is said on the locked screen then.
 */
const WRITE_AT_MOST_MS = 4_000;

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
  /**
   * A change's write for `accountId` goes now, and a lock waits until it is
   * `over`. It is kept as one nobody can tell from here, so a tab closed, or
   * a lock that waited long enough, leaves that said; `refused` puts back
   * what was kept before, as it changed nothing.
   */
  writing(accountId: string): { over: () => void; refused: () => void } {
    waited = false;
    const before = kept.fresh();
    const mine = { accountId, outcome: 'unknown' as const, at: Date.now() };
    kept.set(mine);
    let end = () => {};
    const write = new Promise<void>((resolve) => (end = resolve));
    writes.add(write);
    const over = () => {
      writes.delete(write);
      end();
    };
    return {
      over,
      refused() {
        const now = kept.fresh();
        if (writes.has(write) && now?.at === mine.at && now.outcome === 'unknown') kept.set(before);
        over();
      },
    };
  },
  /** What it came to. */
  landed: (accountId: string, outcome: PassphraseOutcome) =>
    kept.set({ accountId, outcome, at: Date.now() }),
  /** The person used the app with it on screen. */
  seen() {
    if (kept.fresh()?.outcome === 'changed' && !waited) kept.set(null);
  },
  /** What opens `accountId`'s vault is known, or the person was told as they signed out. */
  settled(accountId: string | undefined) {
    waited = false;
    if (passphraseOutcome.get(accountId)) kept.set(null);
  },
  /** For an unlock about to begin: `settled` once it opened, unless a change landed meanwhile. */
  settling(): (accountId: string) => void {
    const before = kept.fresh()?.at;
    return (accountId) => {
      if (kept.fresh()?.at === before) passphraseOutcome.settled(accountId);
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
