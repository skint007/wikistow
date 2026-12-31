import { closeSession, type ClientContext, type UnlockedVault } from '@wikistow/client';
import type { QueryClient } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';
import { desktop } from '../desktop';
import { forgetInTab, rememberInTab, unlocksKeptFor } from './tab-unlock';
import { sharingT } from '../sharing/text';

/**
 * Query keys for anything decrypted start with this, so locking can drop
 * every plaintext the cache holds in one call.
 */
export const PLAIN = 'plain';

export type VaultState =
  | { status: 'locked' }
  | { status: 'unlocked'; ctx: ClientContext; vault: UnlockedVault };

let state: VaultState = { status: 'locked' };
// Keys opened or made on this device but not (yet) the open vault: setup
// before the recovery key is confirmed, recovery before the new passphrase.
let staged: UnlockedVault | null = null;
// Counts what keys still on their way are no longer wanted after: a lock, a
// vault opened, or the page that asked for them left (`stageLater`).
let dropped = 0;
const listeners = new Set<() => void>();
// Each URL made for decrypted bytes, and its bytes, so they can be copied without fetching it.
const blobUrls = new Map<string, Blob>();
// Each with whether it holds anything unsaved now, where it can tell.
const lockGuards = new Map<LockGuard, () => boolean>();
// Those of them that let what they hold go without a word.
const silentGuards = new Set<LockGuard>();
let queryClient: QueryClient | null = null;
// Counts locks, so work started before one can tell it happened.
let epoch = 0;
// The epoch a vault was last opened in.
let openedIn = 0;
// Whose session this tab last knew the browser to hold.
let account: string | null = null;

/**
 * Runs before a requested lock, while the keys still work: save what can be
 * saved, then resolve false to keep the vault open. `ask` puts a yes-or-no
 * question to the person, and answers no when nobody is there (an idle lock).
 */
export type LockGuard = (ask: Ask) => Promise<boolean>;
export type Ask = (question: string) => boolean;

/**
 * For a lock that must not wait on the server: how long each guard may take,
 * and what to ask of one that takes longer, whose work is lost if the answer
 * is yes.
 */
export type LockLimit = { ms: number; question: () => string };

/** What `guard` answers, or `'late'` past `limit`, which starts over at each question it puts to the person. */
async function answerOf(
  guard: LockGuard,
  ask: Ask,
  limit: LockLimit | undefined,
): Promise<boolean | 'late'> {
  if (!limit) return guard(ask);
  let late = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let giveUp = () => {};
  const over = new Promise<'late'>((resolve) => {
    giveUp = () => {
      late = true;
      resolve('late');
    };
  });
  const wait = () => {
    clearTimeout(timer);
    timer = setTimeout(giveUp, limit.ms);
  };
  // Given up on: nothing it asks after that is put to the person.
  const asked: Ask = (question) => {
    if (late) return false;
    const yes = ask(question);
    wait();
    return yes;
  };
  wait();
  try {
    return await Promise.race([guard(asked), over]);
  } finally {
    clearTimeout(timer);
  }
}

type Settling = {
  goOn?: () => Promise<boolean>;
  /** Told when a page opened while `goOn` was asked saves first, before it is asked again. */
  goBack?: () => void;
  limit?: LockLimit;
};

/** Whether a lock forgets the unlock kept between loads, and up to which vault version (`forgetKeptUnlock`). */
type Forgetting = { forget?: boolean; upTo?: number };

/** Whose unlock a lock forgets: the open vault's, or else that of whoever this tab last knew signed in. */
const whose = () => (state.status === 'unlocked' ? state.vault.accountId : account);

/** Run every guard, then `goOn`, as `requestLock` says: whether all agreed, with the vault still open. */
async function settle(
  ask: Ask,
  { goOn = async () => true, goBack = () => {}, limit }: Settling,
): Promise<boolean> {
  const started = epoch;
  const over = () => openedIn > started;
  // Every guard there is as it begins, then those of pages opened while it
  // waited and still open, until none is left that never ran (#1621).
  const ran = new WeakSet<LockGuard>();
  let due = [...lockGuards.keys()];
  do {
    let late = false;
    for (const guard of due) {
      ran.add(guard);
      const answer = await answerOf(guard, ask, limit);
      if (!answer || over()) return false;
      late ||= answer === 'late';
    }
    // Asked once, when all have had their time: a save that hangs may hold
    // up more than one, and what is typed meanwhile is asked about too.
    if (late && !ask(limit!.question())) return false;
    due = [...lockGuards.keys()].filter((guard) => !ran.has(guard));
    if (due.length > 0) continue;
    if (!(await goOn()) || over()) return false;
    due = [...lockGuards.keys()].filter((guard) => !ran.has(guard));
    if (due.length > 0) goBack();
  } while (due.length > 0);
  return true;
}

/** Overwrite a vault's secret keys, so they can't be read from memory later. */
export function zeroVault(vault: UnlockedVault) {
  vault.vaultKey.fill(0);
  for (const identity of [vault.identity, ...vault.retired]) {
    identity.boxSecretKey.fill(0);
    identity.signSecretKey.fill(0);
  }
}

const emit = () => {
  for (const listener of listeners) listener();
};

/**
 * Forget the unlock kept for `accountId` between loads: the desktop app's
 * remembered one, where each account keeps its own, or the browser's copies,
 * its tabs' and any it remembers (`tab-unlock.ts`). Never another account's,
 * whose person may have signed in in another tab since (#1918). With `upTo`,
 * not one remembered at a later vault version, which what was found out of
 * that version says nothing about.
 */
export async function forgetKeptUnlock(accountId: string | null, upTo?: number): Promise<void> {
  if (desktop) await desktop.forgetVault().catch(() => {});
  else if (accountId !== null) await forgetInTab(accountId, upTo).catch(() => {});
}

/**
 * As who is signed in is asked: what forgets the unlocks kept by then, once
 * the answer is nobody. One kept since is of whoever signed in meanwhile.
 */
export async function unlocksKept(): Promise<() => Promise<void>> {
  const accounts = desktop ? [null] : await unlocksKeptFor();
  return async () => {
    for (const accountId of accounts) await forgetKeptUnlock(accountId);
  };
}

/**
 * The unlocked vault lives in this module's memory, never in cookies or the
 * URL. Storage gets only a sealed copy of the vault key: a browser tab's,
 * for its next load, the browser's, when asked to remember (`tab-unlock.ts`),
 * or the desktop app's, when asked to remember. Locking zeroes the keys, wipes the folder keys the
 * session opened (`closeSession`), drops decrypted queries, and
 * revokes the object URLs of decrypted attachments. Keys that stop being
 * used any other way (replaced, or made on a page that was left) are zeroed
 * too.
 */
export const vaultStore = {
  /** Called once by the app, so locking can clear decrypted queries. */
  attach(client: QueryClient) {
    queryClient = client;
  },
  /**
   * Open `vault`. Keys it replaces, open or staged, are zeroed, and what the
   * session it replaces decrypted is dropped, to be read again by this one.
   */
  unlock(ctx: ClientContext, vault: UnlockedVault) {
    if (state.status === 'unlocked' && state.ctx !== ctx) {
      closeSession(state.ctx);
      // Read again by the new session, as replacing keys opens one (#1016):
      // a read the old one hasn't finished would open nothing now its keys
      // are wiped, and shown, every name in it would stay unreadable.
      queryClient?.removeQueries({ queryKey: [PLAIN] });
    }
    if (state.status === 'unlocked' && state.vault !== vault) zeroVault(state.vault);
    if (staged === vault) staged = null;
    vaultStore.dropStaged();
    state = { status: 'unlocked', ctx, vault };
    openedIn = epoch;
    // A browser tab keeps it through a refresh. Keeping it for later visits,
    // and the desktop app keeping it at all, is only when asked to (the
    // unlock page, or Settings in the browser).
    if (!desktop) void rememberInTab(vault.accountId, vault.vaultKey).catch(() => {});
    emit();
  },
  /**
   * Hold keys that aren't the open vault yet, so leaving before they are
   * (`dropStaged`) or staging others zeroes them. Returns `vault`.
   */
  stage(vault: UnlockedVault): UnlockedVault {
    if (staged && staged !== vault) zeroVault(staged);
    staged = vault;
    return vault;
  },
  /**
   * For a page about to open or make keys, which takes a while: what stages
   * them as they come, and answers whether it did. Where the vault locked or
   * opened meanwhile, or the page was left, they are zeroed instead, and
   * what another page staged since stays (#1708).
   */
  stageLater(): (vault: UnlockedVault) => boolean {
    const started = dropped;
    return (vault) => {
      if (dropped === started) vaultStore.stage(vault);
      else zeroVault(vault);
      return dropped === started;
    };
  },
  /** Whether `vault` is still the one staged: once dropped or replaced, its keys are zeroed. */
  isStaged: (vault: UnlockedVault) => staged === vault,
  /**
   * Zero staged keys that were never opened: the page that made them was
   * left. With `only`, those alone, not others staged since.
   */
  dropStaged(only?: UnlockedVault) {
    if (only && staged !== only) return;
    if (!only) dropped += 1;
    if (staged) zeroVault(staged);
    staged = null;
  },
  /**
   * Lock the vault the way a person asks to: every guard runs first, and any
   * of them can keep it open. Guards ask with `ask`, by default a confirm
   * dialog. Resolves whether it locked. `forget` and `upTo` as for `lock`. `goOn` is
   * asked last, once every guard has saved what it could and with the vault
   * still open: false keeps it open too. `limit` keeps a guard from holding
   * it up. One still waiting once the vault locked some other way and opened
   * again, as after a sign-out, is over, and answers false: it was asked of
   * the session before (#1654). Where the vault only locked meanwhile, there is
   * nothing left to lock, but the unlock kept for the session it was asked of
   * goes as asked: whoever signed in since keeps theirs (#1918).
   */
  async requestLock(
    ask: Ask = (question) => window.confirm(question),
    { forget = true, upTo, ...settling }: Settling & Forgetting = {},
  ): Promise<boolean> {
    const own = whose();
    const wasOpen = state.status === 'unlocked';
    if (!(await settle(ask, settling))) return false;
    if (forget) void forgetKeptUnlock(own, upTo);
    if (!wasOpen || state.status === 'unlocked') vaultStore.lock({ forget: false });
    return true;
  },
  /**
   * Save what a requested lock would, with the vault left open, for a reload
   * the person asked for: whether nothing would be lost by it now. Nobody is
   * asked, so what can't be saved within `ms` of its guard answers false. So
   * does what a lock lets go without asking, such as an unsent comment, and
   * keys staged, whose recovery key may be on screen.
   */
  async saveAll(ms: number): Promise<boolean> {
    const saved = await settle(() => false, { limit: { ms, question: () => '' } });
    return saved && staged === null && !vaultStore.unsaved();
  },
  /**
   * Run `guard` before each requested lock until the returned function is
   * called. `unsaved` says whether a lock that asks nobody would lose
   * something of its page now, and `silent` that even a requested one
   * does, without saving or asking, as an unsent comment.
   */
  guardLock(
    guard: LockGuard,
    unsaved: () => boolean = () => false,
    { silent = false }: { silent?: boolean } = {},
  ): () => void {
    lockGuards.set(guard, unsaved);
    if (silent) silentGuards.add(guard);
    return () => {
      lockGuards.delete(guard);
      silentGuards.delete(guard);
    };
  },
  /** Whether a requested lock would lose something now that no question of its asks about. */
  dropsSilently: () => [...silentGuards].some((guard) => lockGuards.get(guard)?.()),
  /** Whether `lock` would lose something typed or changed here. */
  unsaved: () => [...lockGuards.values()].some((unsaved) => unsaved()),
  /**
   * Lock now, without asking anyone: for a session that has already ended.
   * The kept unlock goes too, so the next launch or load asks for the
   * passphrase again, unless `forget` is false: as for a vault this
   * version can't unlock, which says nothing about the key kept. Only this
   * tab's own person's goes (`forgetKeptUnlock`).
   */
  lock({ forget = true, upTo }: Forgetting = {}) {
    epoch += 1;
    if (forget) void forgetKeptUnlock(whose(), upTo);
    if (state.status === 'unlocked') {
      closeSession(state.ctx);
      zeroVault(state.vault);
    }
    vaultStore.dropStaged();
    state = { status: 'locked' };
    queryClient?.removeQueries({ queryKey: [PLAIN] });
    for (const url of blobUrls.keys()) URL.revokeObjectURL(url);
    blobUrls.clear();
    emit();
  },
  /**
   * A `blob:` URL for decrypted bytes, revoked when the vault locks. Pass
   * the epoch from before decrypting: if the vault locked since, there is
   * no URL, so nothing decrypted outlives the lock.
   */
  objectUrl(bytes: Uint8Array, mediaType: string, decryptedIn: number): string {
    if (decryptedIn !== epoch) throw new Error(sharingT()('vault.errors.lockedWhileDecrypting'));
    const blob = new Blob([new Uint8Array(bytes)], { type: mediaType });
    const url = URL.createObjectURL(blob);
    blobUrls.set(url, blob);
    return url;
  },
  /** The bytes behind a URL `objectUrl` made, until it's revoked: CSP refuses to fetch a `blob:` URL. */
  blobOf: (url: string) => blobUrls.get(url),
  /** Revoke a URL `objectUrl` made, before the lock does. */
  revoke(url: string) {
    URL.revokeObjectURL(url);
    blobUrls.delete(url);
  },
  /** Whose session the browser holds, as this tab knows; answers whose it knew before. */
  signedIn(accountId: string): string | null {
    const before = account;
    account = accountId;
    return before;
  },
  get: () => state,
  /** Changes on every lock: compare a value taken earlier to know the keys are gone. */
  epoch: () => epoch,
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
};

export function useVault(): VaultState {
  return useSyncExternalStore(vaultStore.subscribe, vaultStore.get);
}

/** The open session's context. Only for components under the unlocked-vault layout. */
export function useClient(): ClientContext {
  const current = useVault();
  if (current.status !== 'unlocked') throw new Error('The vault is locked');
  return current.ctx;
}
