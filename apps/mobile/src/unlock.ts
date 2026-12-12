// Opening the vault on the phone, and the vault key kept behind the phone's
// face or finger check. Nothing here names the phone: `device.ts` supplies
// its stores and the client library's calls, and tests supply their own.
//
// Unlocking is the browser's (`packages/ui/src/vault/open.ts`) with nothing
// kept for offline use yet: the wrapper is the server's, and the keys are
// taken on the server's word, as a browser that keeps nothing takes them
// (A15). What the phone keeps offline, and the anchor, come with the Pages
// tab (#1013, step 4).
import type { ClientContext, UnlockedVault, VaultCrypto, VaultSecret } from '@wikistow/client';
import { ApiError, createApiClient, noAnswer, type ApiClient } from '@wikistow/client/api';
import { vaultRoutes, type ServedVaultWrapper } from '@wikistow/contracts';
import { z } from 'zod';
import { answerWithin } from './deadline';
import { SERVER_WAIT_MS, sessionFetch, type SecretText, type Session } from './session';

/** An open vault, with the session the client library runs on. */
export interface Unlocked {
  vault: UnlockedVault;
  ctx: ClientContext;
  /** The vault version it opened at, which a remembered key is kept with. */
  version: number;
  /** Gives up every request of the session, running or still to come: what locking does. */
  ended: AbortController;
}

/** Why the vault didn't open. */
export type UnlockProblem =
  /** The passphrase didn't open it. */
  | 'wrongPassphrase'
  /** The account has no vault yet: the browser makes it. */
  | 'noVault'
  /** A vault in a format this version doesn't open. */
  | 'newerFormat'
  /** The server didn't answer. */
  | 'unreachable'
  /** The server no longer knows the session. */
  | 'signedOut'
  | 'failed';

export type UnlockResult = { ok: true; unlocked: Unlocked } | { ok: false; problem: UnlockProblem };

/** The client library's calls the unlock makes, loaded once libsodium is ready. */
export interface VaultLibrary {
  crypto: VaultCrypto;
  openSession(api: ApiClient, vault: UnlockedVault): Promise<ClientContext>;
  closeSession(ctx: ClientContext): void;
  unlocks(wrapper: { format: number }): boolean;
}

/**
 * The phone's store behind its face or finger check: the iOS Keychain or
 * the Android Keystore, with a key the system drops when a face or finger is
 * added. Reading asks for the face or finger, and fails when the person
 * cancels or the check fails; on Android, writing asks too.
 */
export interface GuardedText {
  read(): Promise<string | null>;
  write(text: string): Promise<void>;
  clear(): Promise<void>;
}

/** Where a remembered key is kept: what it is for in the open, and the key behind the check. */
export interface KeyStores {
  /**
   * Which server, account and vault version the remembered key is for, and
   * that there is one at all: read without asking for a face or finger.
   */
  marker: SecretText;
  key: GuardedText;
}

const Marker = z.strictObject({
  server: z.string(),
  accountId: z.string(),
  version: z.number().int(),
});
export type Marker = z.infer<typeof Marker>;

// The guarded copy names what it is for too, so a key can't be taken for
// another account's whatever the open marker says.
const Kept = Marker.extend({ key: z.string().min(1) });

/**
 * How long unlocking waits for the server, all its requests together, their
 * answers' bodies included: a server that stops halfway through one would
 * otherwise leave the unlock waiting for good.
 */
export const UNLOCK_WAIT_MS = 2 * SERVER_WAIT_MS;

/**
 * How long an open session's request may wait for its answer's headers, and
 * then for each part of its body (`answerWithin`), before the app says the
 * server can't be reached.
 */
export const SESSION_WAIT_MS = 2 * SERVER_WAIT_MS;

/**
 * An API client for `session`. While `unlocking()` says so, its requests,
 * and the reading of their answers, end with the one signal it gives for the
 * whole unlock. After that, each waits as an open session's do
 * (`SESSION_WAIT_MS`), and all of them stop once `ended` aborts.
 */
function apiFor(
  session: Session,
  send: typeof fetch,
  unlocking: () => AbortSignal | null,
  { sessionWaitMs = SESSION_WAIT_MS, ended }: { sessionWaitMs?: number; ended?: AbortSignal } = {},
) {
  const signedIn = sessionFetch(session, send);
  const open = answerWithin(signedIn, sessionWaitMs, ended);
  return createApiClient({
    baseUrl: session.server,
    fetch: (url, init) => {
      const limit = unlocking();
      if (!limit) return open(url, init);
      const signal = init?.signal ? AbortSignal.any([init.signal, limit]) : limit;
      return signedIn(url, { ...init, signal });
    },
  });
}

/** The problem an error from the server or the client library comes to. */
function problemOf(error: unknown): UnlockProblem {
  if (error instanceof ApiError) {
    if (error.code === 'vault-missing') return 'noVault';
    if (error.code === 'unauthenticated') return 'signedOut';
    if (noAnswer(error)) return 'unreachable';
    return 'failed';
  }
  const code = error instanceof Error && 'code' in error ? error.code : null;
  if (code === 'decrypt-failed') return 'wrongPassphrase';
  if (code === 'unsupported-format') return 'newerFormat';
  return 'failed';
}

/** The vault the server serves for `session`, or why there is none to unlock. */
export async function servedVault(
  session: Session,
  {
    send,
    library,
    waitMs = UNLOCK_WAIT_MS,
  }: { send: typeof fetch; library: VaultLibrary; waitMs?: number },
): Promise<
  | { ok: true; wrapper: ServedVaultWrapper; version: number }
  /** `version` when the server served a vault this version can't open. */
  | { ok: false; problem: UnlockProblem; version?: number }
> {
  const giveUp = AbortSignal.timeout(waitMs);
  try {
    const served = await apiFor(session, send, () => giveUp).call(vaultRoutes.getVault);
    if (!library.unlocks(served.wrapper))
      return { ok: false, problem: 'newerFormat', version: served.version };
    return { ok: true, ...served };
  } catch (error) {
    return { ok: false, problem: giveUp.aborted ? 'unreachable' : problemOf(error) };
  }
}

/** Overwrite a vault's secret keys, so they can't be read from memory later. */
export function zeroVault(vault: UnlockedVault): void {
  vault.vaultKey.fill(0);
  for (const identity of [vault.identity, ...vault.retired]) {
    identity.boxSecretKey.fill(0);
    identity.signSecretKey.fill(0);
  }
}

/** Close the session and zero the keys: what locking does. */
export function lock(unlocked: Unlocked, library: VaultLibrary): void {
  unlocked.ended.abort(new DOMException('The vault was locked', 'AbortError'));
  library.closeSession(unlocked.ctx);
  zeroVault(unlocked.vault);
}

/**
 * Open the vault `session`'s server serves with `secret`, and start the
 * client library's session on it. Keys opened for a session that then
 * failed to start are zeroed. `version`, when given, is the vault version a
 * remembered key was kept at: a vault that moved since is `changed`, and
 * isn't opened with it.
 */
export async function open(
  session: Session,
  secret: VaultSecret,
  {
    send,
    library,
    version,
    waitMs = UNLOCK_WAIT_MS,
    sessionWaitMs = SESSION_WAIT_MS,
  }: {
    send: typeof fetch;
    library: VaultLibrary;
    version?: number;
    waitMs?: number;
    /** How long the open session's requests wait (`SESSION_WAIT_MS`). */
    sessionWaitMs?: number;
  },
): Promise<UnlockResult | { ok: false; problem: 'changed' }> {
  const giveUp = AbortSignal.timeout(waitMs);
  let limited = true;
  const ended = new AbortController();
  const api = apiFor(session, send, () => (limited ? giveUp : null), {
    sessionWaitMs,
    ended: ended.signal,
  });
  let vault: UnlockedVault | null = null;
  try {
    const served = await api.call(vaultRoutes.getVault);
    // The version before the format: a remembered key for a vault that
    // moved is no use, whatever format it moved to.
    if (version !== undefined && served.version !== version)
      return { ok: false, problem: 'changed' };
    if (!library.unlocks(served.wrapper)) return { ok: false, problem: 'newerFormat' };
    try {
      vault = await library.crypto.unlock({ wrapper: served.wrapper, secret });
    } catch (error) {
      return { ok: false, problem: problemOf(error) };
    }
    // Past the secret: whatever fails from here says nothing about it, so
    // it is never taken for a wrong passphrase or a key to forget.
    const ctx = await library.openSession(api, vault);
    limited = false;
    return { ok: true, unlocked: { vault, ctx, version: served.version, ended } };
  } catch (error) {
    if (vault) zeroVault(vault);
    if (giveUp.aborted) return { ok: false, problem: 'unreachable' };
    const problem = problemOf(error);
    return {
      ok: false,
      problem: problem === 'wrongPassphrase' || problem === 'newerFormat' ? 'failed' : problem,
    };
  }
}

const toBase64 = (bytes: Uint8Array): string => {
  let text = '';
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text);
};

/** The bytes of `text`, or null if it isn't Base64. */
const fromBase64 = (text: string): Uint8Array | null => {
  let raw: string;
  try {
    raw = atob(text);
  } catch {
    return null;
  }
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return bytes;
};

/** What the open marker says is remembered, if it is for this session's server and `accountId`. */
export async function rememberedFor(
  stores: KeyStores,
  session: Session,
  accountId: string,
): Promise<Marker | null> {
  const text = await stores.marker.read().catch(() => null);
  if (!text) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  const marker = Marker.safeParse(parsed);
  if (!marker.success) return null;
  return marker.data.server === session.server && marker.data.accountId === accountId
    ? marker.data
    : null;
}

// How many times each set of stores had a key kept or forgotten. Forgetting
// counts at once, before its clearing starts, so a write still waiting for
// the finger (it can, for as long as the prompt stays open) can tell it was
// overtaken, and work begun before either can tell what it saw is gone.
const changes = new WeakMap<KeyStores, number>();

/** The count of keys kept and forgotten in `stores`, to pass back as `since`. */
export const keyChanges = (stores: KeyStores): number => changes.get(stores) ?? 0;

const changed = (stores: KeyStores) => changes.set(stores, keyChanges(stores) + 1);

/** A key that was forgotten, or kept for someone else, while this one was being kept. */
export class Overtaken extends Error {
  constructor() {
    super('The remembered key changed while this one was being kept');
    this.name = 'Overtaken';
  }
}

/**
 * Keep the open vault's key behind the face or finger check, with what it
 * is for. The marker goes last, so a failure leaves nothing that says a key
 * is there; anything half written is cleared, and the failure stands.
 * `since` is `keyChanges` when the work that asks for it began, as an
 * unlock: if a key was forgotten or kept since, as by signing out while the
 * finger was asked for, this one isn't kept (`Overtaken`).
 */
export async function remember(
  stores: KeyStores,
  session: Session,
  unlocked: Unlocked,
  since = keyChanges(stores),
): Promise<void> {
  const marker: Marker = {
    server: session.server,
    accountId: unlocked.vault.accountId,
    version: unlocked.version,
  };
  const stands = () => {
    if (keyChanges(stores) !== since) throw new Overtaken();
  };
  // Overtaken before writing anything: what's there is someone else's, and stays.
  stands();
  try {
    await stores.key.write(JSON.stringify({ ...marker, key: toBase64(unlocked.vault.vaultKey) }));
    stands();
    await stores.marker.write(JSON.stringify(marker));
    // Forgotten while the marker was written: the forgetting's clearing may
    // have gone first, so this clears again.
    stands();
    changed(stores);
  } catch (error) {
    // Overtaken by another kept key, this one's write may have replaced it:
    // what's there is cleared either way, and that one asks the passphrase
    // next time. Overtaken by a forgetting, there is nothing to keep.
    await drop(stores).catch(() => {});
    throw error;
  }
}

/**
 * Forget the remembered key: the marker first, so the app never asks for a
 * key that is gone. A marker the store won't remove is written over with
 * nothing, which reads back as none. Fails if neither took, as on a phone
 * whose storage can't be written: the key would come back after a restart.
 * The guarded key is removed either way, as far as the store lets it. Counts
 * at once, so a write still waiting for the finger keeps nothing after it.
 */
export function forget(stores: KeyStores): Promise<void> {
  changed(stores);
  return drop(stores);
}

async function drop(stores: KeyStores): Promise<void> {
  let failure: unknown = null;
  try {
    await stores.marker.clear();
  } catch (error) {
    await stores.marker.write('').catch(() => {
      failure = error;
    });
  }
  await stores.key.clear().catch(() => {});
  if (failure) throw failure;
}

/**
 * Forgets the key that was there `since`, where nothing better can be done
 * if it fails: the next open forgets again. A key kept or forgotten since
 * isn't the one this is about, and stays.
 */
const forgetSince = (stores: KeyStores, since: number) =>
  keyChanges(stores) === since ? forget(stores).catch(() => {}) : Promise.resolve();

/** What opening with the remembered key came to. */
export type RememberedResult =
  | UnlockResult
  /** The person cancelled the check, or it failed: the key stays for next time. */
  | { ok: false; problem: 'notChecked' }
  /**
   * The key is gone or no longer opens this vault: the system dropped it
   * after a face or finger was added, or the passphrase changed since.
   * It has been forgotten, and the passphrase is needed.
   */
  | { ok: false; problem: 'forgotten' };

/**
 * Open with the key remembered for `marker`, asking for the face or finger.
 * A vault version that moved since the key was kept means the passphrase
 * changed somewhere else: the key is forgotten before anyone is asked.
 */
export async function openRemembered(
  session: Session,
  marker: Marker,
  stores: KeyStores,
  tools: { send: typeof fetch; library: VaultLibrary; waitMs?: number },
): Promise<RememberedResult> {
  // What is learnt of the key is about the one there now: one kept or
  // forgotten meanwhile, as after signing out and in as someone else, is left be.
  const since = keyChanges(stores);
  const forgetNow = () => forgetSince(stores, since);
  // The version first, which needs no face or finger: nobody is asked for
  // one only to be asked for the passphrase after.
  const served = await servedVault(session, tools);
  if (!served.ok) {
    // A vault this version can't open says nothing of the key, nor does a
    // server that didn't answer: the key stays. Unless the version moved
    // too: then the passphrase changed, whatever the format.
    const moved = served.version !== undefined && served.version !== marker.version;
    if (served.problem === 'noVault' || moved) await forgetNow();
    return { ok: false, problem: served.problem };
  }
  if (served.version !== marker.version) {
    await forgetNow();
    return { ok: false, problem: 'forgotten' };
  }
  // Forgotten or replaced already, as after signing in as someone else:
  // nobody is asked for a face or finger for a key that isn't this one.
  if (keyChanges(stores) !== since) return { ok: false, problem: 'notChecked' };
  let text: string | null;
  try {
    text = await stores.key.read();
  } catch {
    return { ok: false, problem: 'notChecked' };
  }
  // Forgotten or replaced while the finger was asked for: not this one to use.
  if (keyChanges(stores) !== since) return { ok: false, problem: 'notChecked' };
  const kept = text === null ? null : Kept.safeParse(safeJson(text));
  if (
    !kept?.success ||
    kept.data.server !== marker.server ||
    kept.data.accountId !== marker.accountId ||
    kept.data.version !== marker.version
  ) {
    await forgetNow();
    return { ok: false, problem: 'forgotten' };
  }
  const vaultKey = fromBase64(kept.data.key);
  // Not Base64: no key at all. One of the wrong length doesn't open the vault.
  if (vaultKey === null) {
    await forgetNow();
    return { ok: false, problem: 'forgotten' };
  }
  try {
    const opened = await open(
      session,
      { kind: 'vault-key', vaultKey },
      { ...tools, version: marker.version },
    );
    if (opened.ok) return opened;
    // Moved meanwhile, or a key that doesn't open the vault any more.
    if (opened.problem === 'changed' || opened.problem === 'wrongPassphrase') {
      await forgetNow();
      return { ok: false, problem: 'forgotten' };
    }
    return opened;
  } finally {
    vaultKey.fill(0);
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
