import { confirmSession, CryptoError, type ClientContext } from '@wikistow/client';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { PROBE_MS, useConnection } from '../data/connection';
import { whileKeptBy } from '../data/kept-store';
import { invalidateFollowing } from '../data/queries';
import { checkKeptKeys } from './open';
import { onReplacedKeys } from './replaced';
import { forgetKeptUnlock, PLAIN, useVault, vaultStore } from './store';

// Sessions being confirmed, so each runs once at a time.
const confirming = new WeakSet<ClientContext>();
const listeners = new Set<() => void>();
let confirmed = 0;
// Sessions opened offline, but for those whose trees load again as they are confirmed,
// until `takeConfirmedLate` is asked. Marked as the check starts: a session
// counts as confirmed before its check has ended.
const openedOffline = new WeakSet<ClientContext>();

/**
 * Whether `ctx`, confirmed now, was opened offline, said once: what the
 * server was asked for meanwhile loaded with nothing listening for changes,
 * and nothing else loads it again.
 */
export const takeConfirmedLate = (ctx: ClientContext): boolean => openedOffline.delete(ctx);

/**
 * Once the server answers, run what an offline unlock skipped
 * (`confirmSession`; ADR 0009, decision 5). Another installation, or a
 * passphrase changed elsewhere, ends the session: the vault locks as Lock
 * vault does, saving what can be saved first and forgetting a remembered
 * unlock, so the new passphrase is asked for. A vault in a format this
 * version doesn't unlock locks it too, keeping a remembered unlock, and
 * unlocking then asks to update. So does a contacts record
 * that fails against the mark, which the next online unlock then reports.
 * With no answer again, it waits for the next one; any other failure, or
 * a lock an edit that can't be saved keeps off, is tried again shortly.
 *
 * Whatever it comes to, or fails with, is for the session it checked alone,
 * which may be over by then, as after someone else signed in in another tab:
 * the vault open now may be the next person's, and so may the unlock this
 * browser remembers, so the one is left alone and only its own person's
 * unlock is forgotten (#1885, #1918). Nor, for a passphrase changed
 * elsewhere, one they remembered with the new passphrase meanwhile.
 */
export function useConfirmSession() {
  const vault = useVault();
  const { online } = useConnection();
  const ctx = vault.status === 'unlocked' ? vault.ctx : null;
  const accountId = vault.status === 'unlocked' ? vault.vault.accountId : null;
  const queryClient = useQueryClient();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!ctx?.unconfirmed || accountId === null || !online || confirming.has(ctx)) return;
    confirming.add(ctx);
    const current = () => {
      const now = vaultStore.get();
      return now.status === 'unlocked' && now.ctx === ctx;
    };
    const { vaultVersion } = ctx.unconfirmed;
    let retry: ReturnType<typeof setTimeout> | undefined;
    // Of what others wrote, it showed no titles till now (#1560).
    const { byOwnOnly } = ctx.trust;
    // What `useTreeChanges` would load again for it loads again below, once confirmed.
    if (!byOwnOnly) openedOffline.add(ctx);
    // Someone else may sign in in another tab before the server answers (#1846).
    void confirmSession(ctx, { whileKeptBy })
      .then(async (outcome) => {
        if (outcome === 'confirmed') {
          if (current() && byOwnOnly) {
            // One loading now may have read before what nothing heard of (#1990).
            void invalidateFollowing(queryClient, [PLAIN, 'tree']);
            for (const kind of ['trash', 'spaces', 'shared-with-me', 'public-links'])
              void queryClient.invalidateQueries({ queryKey: [PLAIN, kind] });
          }
          return;
        }
        // Keys replaced elsewhere keep a remembered unlock: the unlock page
        // asks whether the person did it (section 4.6).
        // A failed check keeps the behaviour from before: lock and forget.
        const check =
          outcome === 'passphrase-changed' ? await checkKeptKeys().catch(() => null) : null;
        const replaced = check !== null && check.kind !== 'same';
        const forget = outcome !== 'update-app' && !replaced;
        // Opened against no version, as with keys this device replaced: one remembered may
        // be of the new vault, opened in another tab meanwhile, and the next load checks it.
        const remembered = onReplacedKeys(ctx) ? -1 : vaultVersion;
        const upTo = outcome === 'passphrase-changed' ? { upTo: remembered } : {};
        // As an idle lock: nobody is asked, and an edit that can't be saved keeps it open.
        // Asked again once what is typed is saved, as the session may be over by then.
        const goOn = async () => current();
        if (current() && (await vaultStore.requestLock(() => false, { forget, ...upTo, goOn })))
          return;
        // Locked before the answer came, as for a sign-out since given up,
        // which forgets nothing: the unlock kept opens the vault no more either.
        if (forget && vaultStore.get().status === 'locked')
          await forgetKeptUnlock(accountId, upTo.upTo);
      })
      .catch((error: unknown) => {
        if (error instanceof CryptoError && current()) vaultStore.lock();
      })
      .finally(() => {
        confirming.delete(ctx);
        confirmed += 1;
        for (const listener of listeners) listener();
        if (ctx.unconfirmed && current()) {
          retry = setTimeout(() => setAttempt((count) => count + 1), PROBE_MS);
        }
      });
    return () => clearTimeout(retry);
  }, [ctx, accountId, online, attempt, queryClient]);
}

/**
 * Whether `ctx` is confirmed: opened online, or confirmed since. Until it
 * is, the app neither follows changes from the server nor keeps every
 * space current (`useTreeChanges`), and owner work waits, as those come
 * after confirming (decision 4). What's on screen loads again meanwhile.
 */
export function useSessionConfirmed(ctx: ClientContext | null): boolean {
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => confirmed,
  );
  return !ctx?.unconfirmed;
}
