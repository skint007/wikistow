// Opening the vault on the phone, and the vault key kept behind the phone's
// face or finger check. Nothing here names the phone: `device.ts` supplies
// its stores and the client library's calls, and tests supply their own.
//
// Unlocking is the browser's (`packages/ui/src/vault/open.ts`): the wrapper
// is the server's, kept for unlocking offline, or with no answer the one
// kept (ADR 0009, decision 5); the keys are judged against the ones the
// phone last unlocked with, its anchor (section 4.6). Without what the phone
// keeps (`KeptForUnlock`), as in tests, the keys are taken on the server's
// word, as a browser that keeps nothing takes them (A15).
import type {
  agentOperations,
  changeVaultPassphrase,
  contactsOperations,
  fingerprint,
  followOperations,
  keptOperations,
  pinLabel,
  PreparedVault,
  prepareVault,
  registerVault,
  rotatedShareOperations,
  sharingOperations,
  spaceOperations,
  ClientContext,
  confirmNewPassphrase,
  confirmSession,
  CryptoError,
  KeptFile,
  KeptStore,
  keptUnlock,
  keepWrapper,
  PublicIdentity,
  replaceKeysOperations,
  sameKeys,
  UnlockedVault,
  VaultCrypto,
  VaultSecret,
} from '@wikistow/client';
import { ApiError, createApiClient, noAnswer, type ApiClient } from '@wikistow/client/api';
import { vaultRoutes, type ServedVaultWrapper as Wrapper } from '@wikistow/contracts';
import { z } from 'zod';
import { noWord } from './connection';
import { answerWithin, type Link } from './deadline';
import { sameKeyring } from './replace-keys';
import { SERVER_WAIT_MS, sessionFetch, type SecretText, type Session } from './session';

/** An open vault, with the session the client library runs on. */
export interface Unlocked {
  vault: UnlockedVault;
  ctx: ClientContext;
  /** The vault version it opened at, which a remembered key is kept with. */
  version: number;
  /** Gives up every request of the session, running or still to come: what locking does. */
  ended: AbortController;
  /**
   * `fetch` for the session's server, as the session's requests are sent:
   * for a stream the client library reads itself, as the tree's changes.
   */
  fetch: typeof fetch;
  /**
   * When the wrapper it opened was the one the phone kept, with no answer
   * from the server: then the session opened offline, and waits for
   * `confirmSession` (`ctx.unconfirmed`).
   */
  keptAt: string | null;
}

/** Why the vault didn't open. */
export type UnlockProblem =
  /** The passphrase didn't open it. */
  | 'wrongPassphrase'
  /**
   * With no answer from the server, the passphrase didn't open the wrapper
   * the phone kept: it may be from before a passphrase change made elsewhere.
   */
  | 'keptRefused'
  /** Older keys than ones the directory showed replaced them: the new passphrase opens the vault. */
  | 'keysReplaced'
  /** Keys that don't follow from the ones the phone last unlocked with: perhaps an attack. */
  | 'keysRollback'
  /** The account has no vault yet: the browser makes it. */
  | 'noVault'
  /** A vault in a format this version doesn't open. */
  | 'newerFormat'
  /** The server didn't answer. */
  | 'unreachable'
  /** The server no longer knows the session. */
  | 'signedOut'
  /** What was typed as a recovery key isn't the shape of one. */
  | 'malformedKey'
  | 'failed';

export type UnlockResult =
  | { ok: true; unlocked: Unlocked }
  /** `keptAt`, for `keptRefused`: when the wrapper tried was kept. */
  | { ok: false; problem: UnlockProblem; keptAt?: string };

/** The client library's calls the unlock makes, loaded once libsodium is ready. */
export interface VaultLibrary {
  crypto: VaultCrypto;
  openSession(api: ApiClient, vault: UnlockedVault): Promise<ClientContext>;
  closeSession(ctx: ClientContext): void;
  unlocks(wrapper: { format: number }): boolean;
  /** What unlocking with what the phone keeps adds: absent in tests that keep nothing. */
  offline?: OfflineLibrary;
  /** Changing the vault's passphrase (#1265): absent in tests that don't. */
  keys?: KeysLibrary;
  /** Setting up a vault (#1299): absent in tests that don't. */
  setup?: SetupLibrary;
}

/** The client library's calls for setting up a vault, as the web's setup page makes them. */
export interface SetupLibrary {
  prepareVault: typeof prepareVault;
  registerVault: typeof registerVault;
}

/** The client library's calls for changing the vault's passphrase. */
export interface KeysLibrary {
  changeVaultPassphrase: typeof changeVaultPassphrase;
  confirmNewPassphrase: typeof confirmNewPassphrase;
  /** The shortest passphrase taken. */
  minPassphrase: number;
  /** Replace my keys (#1265 part 2). */
  prepareRotation: typeof replaceKeysOperations.prepareRotation;
  sendRotation: typeof replaceKeysOperations.sendRotation;
  rotationLanded: typeof replaceKeysOperations.rotationLanded;
  rotationHash: typeof replaceKeysOperations.rotationHash;
  keepableAgents: typeof replaceKeysOperations.keepableAgents;
  listAgents: typeof agentOperations.listAgents;
  readContacts: typeof contactsOperations.readContacts;
  ownedSpaces: typeof rotatedShareOperations.ownedSpaces;
  /** What is left of moving the shares to the new keys (#1262). */
  planFinishing: typeof rotatedShareOperations.planFinishing;
  listShares: typeof sharingOperations.listShares;
  loadSpaces: typeof spaceOperations.loadSpaces;
  sharedWithMe(ctx: ClientContext): ReturnType<typeof sharingOperations.sharedWithMe>;
  /** The space list and Shared with me as last kept; throws `NotKept` with none. */
  keptSpaceList: typeof keptOperations.keptSpaceList;
  /** People who replaced their keys. */
  followsOf: typeof followOperations.followsOf;
  seeFollow: typeof followOperations.seeFollow;
  declineFollow: typeof followOperations.declineFollow;
  declinedOwnerSpaces: typeof followOperations.declinedOwnerSpaces;
  fingerprint: typeof fingerprint;
  pinLabel: typeof pinLabel;
}

/** The client library's calls for keeping and unlocking offline. */
export interface OfflineLibrary {
  /** `beforeSealing`: before what is kept under earlier keys is sealed again. */
  openSession(
    api: ApiClient,
    vault: UnlockedVault,
    kept: KeptForUnlock,
    beforeSealing?: () => Promise<void>,
  ): Promise<ClientContext>;
  openKeptSession(
    api: ApiClient,
    vault: UnlockedVault,
    kept: KeptForUnlock,
    vaultVersion: number,
  ): Promise<ClientContext | null>;
  keptUnlock: typeof keptUnlock;
  keepWrapper: typeof keepWrapper;
  judgeUnlock: typeof replaceKeysOperations.judgeUnlock;
  checkKeys: typeof replaceKeysOperations.checkKeys;
  sameKeys: typeof sameKeys;
  confirmSession: typeof confirmSession;
  CryptoError: typeof CryptoError;
}

/**
 * What the phone keeps that unlocking reads and keeps (`kept.ts`): the
 * pages and what unlocking offline reads, and the trust marks with the
 * contacts record.
 */
export interface KeptForUnlock {
  content: KeptStore;
  marks: KeptFile;
}

/**
 * `offline` when the app knows the server isn't answering (`Connection`):
 * the server isn't waited on for the wrapper or the session, which open from
 * what's kept at once, and the probe finds the server again.
 */
type Keeping = KeptForUnlock & { lib: OfflineLibrary; offline: boolean };

const keepingWith = (
  library: VaultLibrary,
  kept: KeptForUnlock | undefined,
  offline = false,
): Keeping | null => (kept && library.offline ? { ...kept, lib: library.offline, offline } : null);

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
  {
    sessionWaitMs = SESSION_WAIT_MS,
    ended,
    link,
    held,
  }: {
    sessionWaitMs?: number;
    ended?: AbortSignal;
    link?: Link;
    /**
     * True while nothing may be changed on the server: a session opened
     * offline before `confirmSession` has checked what opening skipped.
     */
    held?: () => boolean;
  } = {},
) {
  const signedIn = sessionFetch(session, send);
  const answering = answerWithin(signedIn, sessionWaitMs, ended, link);
  const open: typeof fetch = (url, init) => {
    const method = (init?.method ?? 'GET').toUpperCase();
    // A change, as a contacts record a read pinned someone into, waits for
    // the confirmation; failing as no answer, it stays queued.
    if (held?.() && method !== 'GET' && method !== 'HEAD')
      return Promise.reject(new TypeError('Not sent until the session is confirmed'));
    return answering(url, init);
  };
  const api = createApiClient({
    baseUrl: session.server,
    fetch: (url, init) => {
      const limit = unlocking();
      if (!limit) return open(url, init);
      const signal = init?.signal ? AbortSignal.any([init.signal, limit]) : limit;
      return signedIn(url, { ...init, signal });
    },
  });
  return Object.assign(api, { open });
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
  if (code === 'malformed') return 'malformedKey';
  if (code === 'unsupported-format') return 'newerFormat';
  return 'failed';
}

/**
 * A wrapper to unlock: the server's, with what the phone kept as it was
 * asked (`before`, for `keepWrapper`), or with no answer the one the phone
 * kept, with when.
 */
type Wrapped = {
  wrapper: Wrapper;
  version: number;
  keptAt: string | null;
  before?: Awaited<ReturnType<ReturnType<typeof keptUnlock>['vaultBefore']>>;
};

/**
 * The wrapper the server serves; with no answer, the one the phone kept, if
 * it kept one (`vaultWrapper`). Otherwise the server's failure stands.
 * `serverOnly`: never the one kept, as for the recovery key.
 */
async function wrapperFor(
  api: ApiClient,
  keeping: Keeping | null,
  giveUp: AbortSignal,
  link?: Link,
  serverOnly = false,
): Promise<Wrapped> {
  // As the connection stood when the wrapper was asked for.
  const period = link?.now();
  // A slow answer never goes over a newer wrapper kept since, as when the
  // account was left meanwhile, opened again, and its passphrase changed (#1928).
  const ask = async (): Promise<Wrapped> => {
    const before = await keeping?.lib.keptUnlock(keeping.content).vaultBefore();
    return { ...(await api.call(vaultRoutes.getVault)), keptAt: null, before };
  };
  if (serverOnly) return ask();
  if (keeping?.offline) {
    const kept = await keeping.lib
      .keptUnlock(keeping.content)
      .vault()
      .catch(() => null);
    if (kept) return kept;
  }
  try {
    return await ask();
  } catch (error) {
    const silent = giveUp.aborted || noWord(error);
    const kept =
      keeping && silent
        ? await keeping.lib
            .keptUnlock(keeping.content)
            .vault()
            .catch(() => null)
        : null;
    if (!kept) throw error;
    // No answer, though it may have sent headers and stalled: the app is
    // offline, so what follows opens from what's kept without waiting again.
    if (period !== undefined) link?.lost(period);
    return kept;
  }
}

/** The vault the server serves for `session`, or with no answer the one kept, or why there is none. */
export async function servedVault(
  session: Session,
  {
    send,
    library,
    kept,
    offline,
    link,
    waitMs = UNLOCK_WAIT_MS,
  }: {
    send: typeof fetch;
    library: VaultLibrary;
    kept?: KeptForUnlock;
    offline?: boolean;
    /** Told when the server gives no answer, so the app goes offline (`Connection`). */
    link?: Link;
    waitMs?: number;
  },
): Promise<
  | ({ ok: true } & Wrapped)
  /** `version` when the server served a vault this version can't open. */
  | { ok: false; problem: UnlockProblem; version?: number }
> {
  const giveUp = AbortSignal.timeout(waitMs);
  try {
    const api = apiFor(session, send, () => giveUp);
    const served = await wrapperFor(api, keepingWith(library, kept, offline), giveUp, link);
    if (!library.unlocks(served.wrapper))
      return { ok: false, problem: 'newerFormat', version: served.version };
    return { ok: true, ...served };
  } catch (error) {
    return { ok: false, problem: giveUp.aborted ? 'unreachable' : problemOf(error) };
  }
}

/** What registering a vault made on the phone came to (`registerPrepared`). */
export type Registered =
  | { kind: 'registered' }
  /** Another vault was registered for the account meanwhile: this one wasn't, and is of no use. */
  | { kind: 'exists' }
  | { kind: 'signedOut' }
  | { kind: 'unreachable' }
  | { kind: 'failed'; error: unknown };

/**
 * Register a vault made on the phone (`prepareVault`), as the web's setup
 * does once the recovery key is saved. Safe to repeat: the server takes the
 * same vault again, so a lost answer is sent again with the same one.
 */
export async function registerPrepared(
  session: Session,
  prepared: PreparedVault,
  {
    send,
    library,
    waitMs = UNLOCK_WAIT_MS,
  }: { send: typeof fetch; library: VaultLibrary; waitMs?: number },
): Promise<Registered> {
  if (!library.setup) return { kind: 'failed', error: new Error('This build makes no vaults') };
  const giveUp = AbortSignal.timeout(waitMs);
  try {
    await library.setup.registerVault(
      apiFor(session, send, () => giveUp),
      prepared,
    );
    return { kind: 'registered' };
  } catch (error) {
    if (giveUp.aborted || noAnswer(error)) return { kind: 'unreachable' };
    if (error instanceof ApiError && error.code === 'vault-exists') return { kind: 'exists' };
    if (error instanceof ApiError && error.code === 'unauthenticated') return { kind: 'signedOut' };
    return { kind: 'failed', error };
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
 * Whether the phone may open a vault that unlocked to `vault` (section 4.6,
 * **When someone else rotated**), as the browser judges it (`judgeOpened`,
 * after `checkKeptKeys`): against the keys it last unlocked with. Online,
 * the directory is asked first what became of those keys: a valid chain to
 * newer ones is noted beside the anchor, so the older keys the vault may
 * still serve don't open (`replaced-elsewhere`), and newer keys open only
 * where that chain reaches them. Offline, the wrapper is the one the phone
 * kept, which never moved past keys it took, and what was noted stands.
 *
 * `replaced-here`, offline only: the keys are the ones this phone replaced
 * itself, and it hasn't opened a session with the new ones yet
 * (`replacedKeys`), so what it keeps still opens with the old alone (#1924).
 * `landed-meanwhile`, online only: the directory showed the phone's own new
 * keys after the server had served the old vault, so it is asked again.
 */
async function judged(
  api: ApiClient,
  keeping: Keeping,
  vault: UnlockedVault,
  online: boolean,
  approved: PublicIdentity | null,
): Promise<'ok' | 'replaced-here' | 'landed-meanwhile' | 'replaced-elsewhere' | 'rollback'> {
  const { lib } = keeping;
  const unlock = lib.keptUnlock(keeping.content);
  let kept = await unlock.anchor();
  const at = vault.identity.public;
  // What the phone keeps is this account's on this server (`keptFor`), so
  // its anchor is this person's: keys of another identity aren't theirs.
  if (kept && kept.anchor.id !== at.id) return 'rollback';
  const mine = kept !== null;
  // The newest keys the directory showed with a chain from the anchor.
  let reached: PublicIdentity | null = null;
  if (online && kept && mine) {
    let followed: Followed;
    try {
      followed = await follow(api, lib, unlock, kept);
    } catch (error) {
      // Newer keys open only on the directory's word; keys at the anchor
      // go on what was noted before.
      if (at.keyVersion > kept.anchor.keyVersion) throw error;
      followed = null;
    }
    // Keys the directory shows in place of those noted, without a chain
    // from them: perhaps an attack, whatever the vault opened to.
    if (followed === 'substituted') return 'rollback';
    if (followed?.landed && lib.sameKeys(followed.landed, at)) return 'landed-meanwhile';
    if (followed) ({ kept, reached } = followed);
  }
  if (!online && kept) {
    const replaced = await unlock.replacedKeys();
    // Not once the directory showed someone else's keys after its own.
    if (replaced && lib.sameKeys(replaced.to, kept.anchor) && lib.sameKeys(replaced.from, at))
      return kept.successor ? 'replaced-elsewhere' : 'replaced-here';
  }
  const judgement = lib.judgeUnlock(kept, vault);
  if (judgement !== 'ok' || !kept || !mine || at.keyVersion <= kept.anchor.keyVersion) {
    return judgement;
  }
  // Offline, keys newer than the anchor that the directory once showed
  // (the successor noted) open as online, once the person said so.
  if (!online) return approved && lib.sameKeys(approved, at) ? 'ok' : 'replaced-elsewhere';
  if (!reached || !lib.sameKeys(reached, at)) return 'rollback';
  // Keys the person hasn't said were theirs: asked first, as at the start.
  return approved && lib.sameKeys(approved, at) ? 'ok' : 'replaced-elsewhere';
}

type Followed =
  | {
      kept: NonNullable<Awaited<ReturnType<ReturnType<typeof keptUnlock>['anchor']>>>;
      reached: PublicIdentity;
      /** The keys from before, where the phone's own rotation turned out to have landed just now. */
      landed?: PublicIdentity;
    }
  | 'substituted'
  | null;

/**
 * Ask the directory what became of the keys noted: the successor where one
 * is, so a newer chain must run through it, else the anchor. A chain to
 * newer keys is noted as the successor, over the anchor it was asked from.
 * The keys reached, or `substituted`.
 */
async function follow(
  api: ApiClient,
  lib: OfflineLibrary,
  unlock: ReturnType<typeof keptUnlock>,
  kept: NonNullable<Awaited<ReturnType<ReturnType<typeof keptUnlock>['anchor']>>>,
): Promise<Followed> {
  const from = kept.successor ?? kept.anchor;
  // A rotation this phone sent, with no answer kept yet (`keepSentRotation`):
  // its statement, if the server shows it, is the person's own.
  const sent = await unlock.sentRotation().catch(() => null);
  const check = await lib.checkKeys(api, from, { sent: sent?.statementHash ?? null });
  if (check.kind === 'substituted') return 'substituted';
  if (check.kind === 'replaced' && check.own && !kept.successor) {
    // This phone's own rotation, landed while the app that sent it closed:
    // the anchor moves as if it had answered, and the new passphrase opens.
    const now = await unlock.anchor();
    if (now && lib.sameKeys(now.anchor, kept.anchor) && !now.successor) {
      const moved = { ...now, anchor: check.current, successor: null };
      // Before the anchor moves: the vault kept is still the old keys'.
      await unlock.keepReplacedKeys({ from: now.anchor, to: check.current });
      // What was sent is forgotten only once the anchor holds the new keys:
      // failing that, the next check still knows the statement as its own.
      // Not kept: no answer here. The statement stays noted, and the next
      // check takes it as the phone's own again; it is never noted as
      // someone else's successor.
      await unlock.keepAnchor(moved);
      await unlock.forgetSentRotation().catch(() => {});
      return { kept: moved, reached: check.current, landed: now.anchor };
    }
  }
  if (check.kind === 'same') return { kept, reached: from };
  const now = await unlock.anchor();
  const same =
    now &&
    lib.sameKeys(now.anchor, kept.anchor) &&
    (now.successor === null) === (kept.successor === null) &&
    (!now.successor || !kept.successor || lib.sameKeys(now.successor, kept.successor));
  if (!same) return { kept, reached: from };
  const next = { ...now, successor: check.current };
  await unlock.keepAnchor(next).catch(() => {});
  return { kept: next, reached: check.current };
}

/**
 * Move the anchor to the keys the phone unlocked with. A successor the
 * directory showed (`checkKept`) stays until the anchor reaches it.
 */
async function keepAnchor(keeping: Keeping, identity: PublicIdentity): Promise<void> {
  const kept = keeping.lib.keptUnlock(keeping.content);
  const before = await kept.anchor();
  const successor =
    before?.successor &&
    before.successor.id === identity.id &&
    identity.keyVersion < before.successor.keyVersion
      ? before.successor
      : null;
  await kept.keepAnchor({ anchor: identity, successor });
}

/**
 * Before what the phone remembered is forgotten because the vault moved:
 * what the directory says of the keys the phone last unlocked with
 * (`checkKeptKeys`). A valid chain to keys it doesn't hold is noted beside
 * the anchor, so the phone opens nothing older until it unlocks at those
 * keys. Anything that fails leaves what was noted before.
 */
export async function checkKept(
  session: Session,
  { send, library, kept }: { send: typeof fetch; library: VaultLibrary; kept?: KeptForUnlock },
): Promise<KeysNews> {
  const keeping = keepingWith(library, kept);
  if (!keeping) return null;
  const { lib } = keeping;
  const unlock = lib.keptUnlock(keeping.content);
  // Keys this phone made itself, with no session on them yet.
  const ownKeys = async (anchor: PublicIdentity) => {
    const own = await unlock.replacedKeys();
    return own !== null && lib.sameKeys(own.to, anchor);
  };
  let before: Awaited<ReturnType<typeof unlock.anchor>> = null;
  try {
    before = await unlock.anchor();
    if (!before) return null;
    // Only this account's person: identity IDs stay through rotations.
    const me = await unlock.me();
    if (me?.identity && me.identity.id !== before.anchor.id) return null;
    const giveUp = AbortSignal.timeout(UNLOCK_WAIT_MS);
    const followed = await follow(
      apiFor(session, send, () => giveUp),
      lib,
      unlock,
      before,
    );
    if (followed === 'substituted') return 'substituted';
    if (!followed) return 'same';
    if (followed.kept.successor) return 'replaced';
    return (await ownKeys(followed.kept.anchor)) ? 'replacedHere' : 'same';
  } catch {
    // Without a clear answer, what the phone noted before stands.
    if (before?.successor) return 'replaced';
    return before && (await ownKeys(before.anchor)) ? 'replacedHere' : null;
  }
}

/**
 * Keep the hash of a rotation statement about to be sent, or forget it once
 * there is a definite answer (#1265, as the web's `keepSentRotation`): an
 * app closed in the middle of the send then knows the statement the server
 * shows as this phone's own (`follow`), rather than asking who replaced the
 * keys. Nothing where the phone keeps nothing.
 */
export async function keepSentRotation(
  { library, kept }: { library: VaultLibrary; kept?: KeptForUnlock },
  statementHash: string | null,
): Promise<void> {
  const keeping = keepingWith(library, kept);
  if (!keeping) return;
  const unlock = keeping.lib.keptUnlock(keeping.content);
  if (statementHash === null) await unlock.forgetSentRotation();
  else await unlock.keepSentRotation({ statementHash });
}

/**
 * Take the keys a rotation of the person's keys made, which the server
 * took (#1265), as the phone's own, as the web does after Replace my keys
 * lands: they become the anchor, and only then is the statement sent
 * forgotten; the keys replaced are noted, for a phone that then can't keep
 * the new wrapper (`replacedKeys`, #1924); the wrapper the server serves now is kept for unlocking
 * offline if it is the rotation's (`mine`). Run once the old vault has
 * locked, so it needs only the new keys' public half: nothing of the old
 * vault is open meanwhile. A step that fails leaves the next unlock to find
 * the rotation as the phone's own, from the statement still noted (`follow`).
 */
export async function keepRotated(
  session: Session,
  identity: PublicIdentity,
  {
    send,
    library,
    kept,
    mine,
    waitMs = UNLOCK_WAIT_MS,
  }: {
    send: typeof fetch;
    library: VaultLibrary;
    kept?: KeptForUnlock;
    /** Whether a wrapper served is the rotation's own. */
    mine: (wrapper: Wrapper) => boolean;
    waitMs?: number;
  },
): Promise<void> {
  const keeping = keepingWith(library, kept);
  if (!keeping) return;
  const unlock = keeping.lib.keptUnlock(keeping.content);
  const before = await unlock.anchor();
  if (before && !keeping.lib.sameKeys(before.anchor, identity))
    await unlock.keepReplacedKeys({ from: before.anchor, to: identity }).catch(() => {});
  const anchored = await keepAnchor(keeping, identity).then(
    () => true,
    () => false,
  );
  if (anchored) await unlock.forgetSentRotation().catch(() => {});
  const giveUp = AbortSignal.timeout(waitMs);
  // As an unlock's answer, never over a newer one kept since (#1928).
  const keptBefore = await unlock.vaultBefore();
  const served = await apiFor(session, send, () => giveUp)
    .call(vaultRoutes.getVault)
    .catch(() => null);
  if (served && mine(served.wrapper))
    await keeping.lib
      .keepWrapper(keeping.content, { ...served, before: keptBefore })
      .catch(() => {});
}

/** The keys noted as replacing the anchor's (`checkKept`), which "I did this" approves; null for none. */
export async function notedSuccessor({
  library,
  kept,
}: {
  library: VaultLibrary;
  kept?: KeptForUnlock;
}): Promise<PublicIdentity | null> {
  const keeping = keepingWith(library, kept);
  if (!keeping) return null;
  const anchor = await keeping.lib
    .keptUnlock(keeping.content)
    .anchor()
    .catch(() => null);
  return anchor?.successor ?? null;
}

/**
 * What the phone noted of its keys, with no word from the directory, as
 * offline: replaced, where a successor is noted beside the anchor, so the
 * person is asked again; else null.
 */
export async function keptKeysNews({
  library,
  kept,
}: {
  library: VaultLibrary;
  kept?: KeptForUnlock;
}): Promise<KeysNews> {
  const keeping = keepingWith(library, kept);
  if (!keeping) return null;
  const anchor = await keeping.lib
    .keptUnlock(keeping.content)
    .anchor()
    .catch(() => null);
  return anchor?.successor ? 'replaced' : null;
}

/**
 * What the directory says of the keys the phone last unlocked with: the
 * same; replaced, by a chain from them, so the new passphrase is needed;
 * substituted, without one, which may be an attack; replaced here, by this
 * phone, which hasn't opened a session with the new ones yet; or null for
 * nothing to say, as with nothing kept or no answer.
 */
export type KeysNews = 'same' | 'replaced' | 'substituted' | 'replacedHere' | null;

/**
 * For the first session with the keys this phone replaced its own with, or
 * null for any other: how what is kept moves from the old vault to the one
 * `served`. Until the server has answered the session, the old vault may
 * open offline, so it stays as it was. `marks` are sealed under the new keys
 * as soon as a session begins, so their writes wait: the old vault would
 * find none, and write over those that are there, and a server could then go
 * back on what the phone had seen (section 6.8). `move`, before the pages
 * and the queue are sealed again, keeps the new vault instead: opened
 * halfway through that, the old one would hide changes not sent yet.
 */
async function movingTo(keeping: Keeping, vault: UnlockedVault, served: Wrapped) {
  const { lib, marks } = keeping;
  const unlock = lib.keptUnlock(keeping.content);
  const replaced = await unlock.replacedKeys();
  if (!replaced || !lib.sameKeys(replaced.to, vault.identity.public)) return null;
  const before = await unlock.vault();
  if (before && sameKeyring(before.wrapper, served.wrapper)) {
    // Moved already, as by an unlock cut short, or as the keys landed.
    await unlock.forgetReplacedKeys().catch(() => {});
    return null;
  }
  let moved = () => {};
  let giveUp = () => {};
  const settled = new Promise<void>((resolve, reject) => {
    moved = resolve;
    giveUp = () => reject(new Error('The session with the new keys didn’t open'));
  });
  // Given up with no write waiting, nobody hears of it.
  settled.catch(() => {});
  const turn = <T>(work: () => Promise<T>) => (marks.exclusive ? marks.exclusive(work) : work());
  const held: KeptFile = { ...marks, exclusive: (work) => settled.then(() => turn(work)) };
  const move = async () => {
    await lib.keepWrapper(keeping.content, served);
    // The old vault opens nothing here from now on.
    await unlock.forgetReplacedKeys().catch(() => {});
    moved();
  };
  return { marks: held, move, giveUp };
}

/**
 * The vault version of a session on keys this phone replaced (`replaced-here`):
 * equal to none, itself included, so `confirmSession` never confirms it,
 * whatever version the server serves. It ends in a lock once the server
 * answers, as one opened before a passphrase change elsewhere does.
 */
const NO_VERSION = NaN;

/**
 * Open the vault `session`'s server serves with `secret`, and start the
 * client library's session on it. Keys opened for a session that then
 * failed to start are zeroed. `version`, when given, is the vault version a
 * remembered key was kept at: a vault that moved since is `changed`, and
 * isn't opened with it.
 *
 * With `kept`, what the phone keeps: the wrapper served is kept for
 * unlocking offline, the keys are judged against the anchor and become it,
 * and the session keeps its marks and pages there. With no answer from the
 * server, the vault opens against the wrapper kept and the session from
 * what's kept (`openKeptSession`), to be confirmed once the server answers.
 *
 * After the phone replaced its own keys, the old vault it kept opens what it
 * keeps, offline only, until the server answers a session with the new keys
 * (#1924):
 * until then nothing else can, as it is all sealed under the old ones. That
 * session is never confirmed, starts nothing with the server, and leaves the
 * anchor at the new keys.
 */
export async function open(
  session: Session,
  secret: VaultSecret,
  {
    send,
    library,
    version,
    kept,
    offline,
    approved = null,
    link,
    serverOnly = false,
    waitMs = UNLOCK_WAIT_MS,
    sessionWaitMs = SESSION_WAIT_MS,
  }: {
    send: typeof fetch;
    library: VaultLibrary;
    version?: number;
    kept?: KeptForUnlock;
    /** The app knows the server isn't answering: what's kept opens at once. */
    offline?: boolean;
    /**
     * The keys the person said they replaced theirs with ("I did this"):
     * keys newer than the anchor open only if they are these. Others are
     * refused as `keysReplaced`, so the person is asked first, however the
     * phone learnt of them (section 4.6).
     */
    approved?: PublicIdentity | null;
    /** Told whether the open session's requests are answered (`answerWithin`). */
    link?: Link;
    /**
     * The server's wrapper and session only, never what the phone kept, as
     * the recovery key opens (#1265): with no answer, nothing opens. The
     * keys are still judged against those the phone last unlocked with.
     */
    serverOnly?: boolean;
    waitMs?: number;
    /** How long the open session's requests wait (`SESSION_WAIT_MS`). */
    sessionWaitMs?: number;
  },
): Promise<UnlockResult | { ok: false; problem: 'changed' }> {
  const giveUp = AbortSignal.timeout(waitMs);
  let limited = true;
  const ended = new AbortController();
  // The session, once it opened: offline, its changes wait for confirmation.
  let started: ClientContext | null = null;
  const api = apiFor(session, send, () => (limited ? giveUp : null), {
    sessionWaitMs,
    ended: ended.signal,
    ...(link && { link }),
    held: () => !!started?.unconfirmed,
  });
  const keeping = keepingWith(library, kept, !serverOnly && offline);
  // As the connection stood when the unlock began.
  const period = link?.now();
  let vault: UnlockedVault | null = null;
  try {
    let served = await wrapperFor(api, keeping, giveUp, link, serverOnly);
    let judgement: Awaited<ReturnType<typeof judged>>;
    do {
      // The version before the format: a remembered key for a vault that
      // moved is no use, whatever format it moved to.
      if (version !== undefined && served.version !== version)
        return { ok: false, problem: 'changed' };
      if (!library.unlocks(served.wrapper)) return { ok: false, problem: 'newerFormat' };
      // The wrapper served is kept only once it opened to keys the phone
      // takes (below): one the directory then shows substituted mustn't
      // stand in for the last one that was good (section 4.6).
      try {
        vault = await library.crypto.unlock({ wrapper: served.wrapper, secret });
      } catch (error) {
        const problem = problemOf(error);
        if (problem === 'wrongPassphrase' && served.keptAt)
          return { ok: false, problem: 'keptRefused', keptAt: served.keptAt };
        return { ok: false, problem };
      }
      // Past the secret: whatever fails from here says nothing about it, so
      // it is never taken for a wrong passphrase or a key to forget.
      judgement = keeping
        ? await judged(api, keeping, vault, served.keptAt === null, approved)
        : 'ok';
      if (judgement === 'rollback' || judgement === 'replaced-elsewhere') {
        zeroVault(vault);
        return {
          ok: false,
          problem: judgement === 'rollback' ? 'keysRollback' : 'keysReplaced',
        };
      }
      // Only once: the anchor is at the new keys now, so the old vault served
      // again is a rollback.
      if (judgement === 'landed-meanwhile') {
        zeroVault(vault);
        vault = null;
        served = await wrapperFor(api, keeping, giveUp, link, serverOnly);
      }
    } while (vault === null);
    const online = served.keptAt === null;
    const replacedHere = judgement === 'replaced-here';
    // The first session with keys this phone replaced its own with: what is
    // kept stays the old vault's until the server has answered it.
    const moving = keeping && !replacedHere ? await movingTo(keeping, vault, served) : null;
    if (keeping && online && !moving) await keeping.lib.keepWrapper(keeping.content, served);
    const vaultVersion = replacedHere ? NO_VERSION : (version ?? served.version);
    let ctx: ClientContext;
    // With the kept wrapper, the session opens from what's kept first: the
    // server gave no answer for the wrapper, and isn't waited on again.
    const keptFirst =
      keeping && !online
        ? await keeping.lib.openKeptSession(api, vault, keeping, vaultVersion)
        : null;
    // Replaced keys start nothing with the server.
    if (replacedHere && !keptFirst) {
      zeroVault(vault);
      return { ok: false, problem: 'unreachable' };
    }
    try {
      if (keptFirst) ctx = keptFirst;
      else
        ctx = keeping
          ? await keeping.lib.openSession(
              api,
              vault,
              moving ? { ...keeping, marks: moving.marks } : keeping,
              moving?.move,
            )
          : await library.openSession(api, vault);
    } catch (error) {
      moving?.giveUp();
      // Nothing is kept under the new keys yet for them to open.
      const offline =
        keeping && !moving && !serverOnly && (giveUp.aborted || noWord(error))
          ? await keeping.lib.openKeptSession(api, vault, keeping, vaultVersion)
          : null;
      if (!offline) throw error;
      ctx = offline;
      // No answer for the session, though it may have sent headers and
      // stalled: the app is offline until the server answers again.
      if (period !== undefined) link?.lost(period);
    }
    // The server answered the session but not the wrapper: what that skipped is checked later.
    if (!online && !ctx.unconfirmed) ctx.unconfirmed = { vaultVersion };
    started = ctx;
    limited = false;
    // Replaced keys never move the anchor back.
    if (keeping && !replacedHere) await keepAnchor(keeping, vault.identity.public).catch(() => {});
    return {
      ok: true,
      unlocked: {
        vault,
        ctx,
        version: served.version,
        ended,
        keptAt: served.keptAt,
        fetch: api.open,
      },
    };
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
  tools: {
    send: typeof fetch;
    library: VaultLibrary;
    kept?: KeptForUnlock;
    offline?: boolean;
    approved?: PublicIdentity | null;
    link?: Link;
    waitMs?: number;
  },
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
    // Keys replaced elsewhere, or put in their place, keep the key, as the
    // web does: the person is asked who did it, or warned.
    const news = moved ? await checkKept(session, tools) : null;
    if (news === 'replaced') return { ok: false, problem: 'keysReplaced' };
    if (news === 'substituted') return { ok: false, problem: 'keysRollback' };
    if (served.problem === 'noVault' || moved) await forgetNow();
    return { ok: false, problem: served.problem };
  }
  if (served.version !== marker.version) {
    // Offline, the wrapper kept moved since the key was: an unlock online
    // after a passphrase change kept the new one.
    const news = served.keptAt === null ? await checkKept(session, tools) : null;
    if (news === 'replaced') return { ok: false, problem: 'keysReplaced' };
    if (news === 'substituted') return { ok: false, problem: 'keysRollback' };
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
      // The wrapper served got no answer: the unlock goes on from what's kept.
      { ...tools, version: marker.version, offline: tools.offline || served.keptAt !== null },
    );
    if (opened.ok) return opened;
    // Moved while the face or finger was asked for: what the directory says
    // of the keys is noted first, as for a version moved before.
    const news = opened.problem === 'changed' ? await checkKept(session, tools) : null;
    if (news === 'replaced') return { ok: false, problem: 'keysReplaced' };
    if (news === 'substituted') return { ok: false, problem: 'keysRollback' };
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
