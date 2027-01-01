import {
  closeSession,
  CryptoError,
  inlineVaultCrypto,
  keepWrapper,
  keptUnlock,
  openKeptSession,
  openSession,
  replaceKeysOperations,
  sameKeys,
  vaultWrapper,
  unlocks,
  type ClientContext,
  type KeptFile,
  type KeptStore,
  type UnlockedVault,
  type VaultSecret,
} from '@wikistow/client';
import { ApiError, noAnswer } from '@wikistow/client/api';
import { vaultRoutes } from '@wikistow/contracts';
import { api, quietApi, readingApi } from '../api';
import { notSigningOut, openUnlessSigningOut } from '../auth/signing-out';
import { browserTrustMarks, keptStore, tellKeysReplaced, whileKeptBy } from '../data/kept-store';
import { desktop } from '../desktop';
import { lockedForSignOut, otherTabsLocked } from './other-tabs';
import { NO_VERSION } from './replaced';
import { vaultStore, zeroVault } from './store';
import { forgetCopy, forgetInBrowser, rememberedInTab, rememberInBrowser } from './tab-unlock';
import { workerVaultCrypto } from './worker-crypto';
import { sharingT } from '../sharing/text';

/**
 * Where this device keeps its contacts record and No going back marks
 * between sessions (`KeptMarks`): the desktop app with a trusted secret
 * store, and the browser in its kept database; or null, as on a desktop
 * without one, which keeps them for one session.
 */
async function keptMarks(): Promise<KeptFile | null> {
  if (!desktop) return browserTrustMarks;
  const device = (await desktop.secureStorage().catch(() => false)) ? desktop : null;
  return device && { read: () => device.trustMarks(), write: (s) => device.keepTrustMarks(s) };
}

/** This device's store for offline use, or null if it can't keep anything. */
const keptContent = async () => (await keptStore().catch(() => null))?.store ?? null;

/** A vault wrapper as the server answered (`vaultWrapper`). */
type Served = Parameters<typeof keepWrapper>[1];

/**
 * Start the session for an unlocked vault. It keeps its marks and pages
 * for offline use where the device can (`keptMarks`, `keptStore`). With no
 * answer from the server, it opens from what the device kept (ADR 0009,
 * decision 5), to be confirmed once the server answers (`confirmSession`):
 * `vaultVersion` is the vault version it unlocked against. `served` is the
 * vault's wrapper, kept for unlocking offline: at once, or where it holds
 * newer keys than the one kept, once the session has its answers (`movingTo`).
 * `replacing`, as this device's keys were just replaced: the vault kept goes
 * then, though the new one wasn't served.
 */
export async function startSession(
  vault: UnlockedVault,
  {
    vaultVersion,
    served,
    replacing = false,
  }: { vaultVersion?: number; served?: Served; replacing?: boolean } = {},
): Promise<ClientContext> {
  const [kept, content] = await Promise.all([keptMarks(), keptContent()]);
  // Opened with the vault kept, as with no answer: that is this one already.
  const fromKept = vaultVersion !== undefined && !served;
  const moving =
    content && !fromKept ? await movingTo(content, kept, vault, served, replacing) : null;
  try {
    return await openSession(api, vault, {
      ...(kept && { kept: moving?.marks ?? kept }),
      ...(content && { content }),
      ...(moving && { beforeSealing: moving.move }),
    });
  } catch (error) {
    moving?.giveUp();
    // While it moves, nothing is kept under the new keys yet for them to open.
    const offline =
      noAnswer(error) && !moving && kept && content && vaultVersion !== undefined
        ? await openKeptSession(api, vault, { kept, content, vaultVersion })
        : null;
    if (!offline) throw error;
    return offline;
  }
}

// How long the first session with new keys waits for the browser's other
// tabs, which hold the old ones, to save and lock.
const TABS_LOCK_MS = 5_000;

/**
 * How what this device keeps moves from the old keys' vault to `vault`, whose
 * keys replaced them, or null where there is nothing to move. Everything kept
 * is sealed under the old keys until a session with the new ones has opened,
 * so until the server has answered that session the old vault stays the one
 * kept: it alone opens anything offline (#1948). The vault kept is what says
 * whose keys the rest is under, for every tab:
 *
 * - `marks` are sealed under the new keys as soon as a session begins, so
 *   their writes wait for `move`: an old vault opened meanwhile would find
 *   none, and trust a server that went back on them (section 6.8).
 * - `move`, before the pages and the queue are sealed again, keeps the new
 *   vault in the old one's place. Opened on what is half moved, the old one
 *   would hide changes not sent yet. Then the tabs that have it open save and
 *   lock, so what was typed there is in the queue as that is sealed again.
 */
async function movingTo(
  content: KeptStore,
  kept: KeptFile | null,
  vault: UnlockedVault,
  served: Served | undefined,
  replacing: boolean,
) {
  const unlock = keptUnlock(content);
  const [old, replaced] = await Promise.all([unlock.vault(), unlock.replacedKeys()]);
  const noted = replaced !== null && sameKeys(replaced.to, vault.identity.public);
  const same = served && (!old || sameKeyring(old.wrapper, served.wrapper));
  if (same) {
    await whileKeptBy(vault.accountId, async () => {
      await keepWrapper(content, served);
      // Left by a move cut short.
      if (noted) await unlock.forgetReplacedKeys().catch(() => {});
    });
  }
  if (same || !old || (!served && !replacing)) return null;
  let moved = () => {};
  let giveUp = () => {};
  const settled = new Promise<void>((resolve, reject) => {
    moved = resolve;
    giveUp = () => reject(new Error('The session with the new keys didn’t open'));
  });
  // Given up with no write waiting, nobody hears of it.
  settled.catch(() => {});
  const marks: KeptFile | null = kept && {
    ...kept,
    exclusive: (work) => settled.then(() => (kept.exclusive ? kept.exclusive(work) : work())),
  };
  const move = async () => {
    let how: 'refused' | 'here' | 'elsewhere' = 'refused';
    await whileKeptBy(vault.accountId, async () => {
      // Locked as it opened: its keys are wiped, and seal nothing again.
      if (vault.vaultKey.every((byte) => byte === 0)) return;
      const isOld = async () => {
        const now = await unlock.vault();
        return now !== null && sameKeyring(now.wrapper, old.wrapper);
      };
      how = (await isOld()) ? 'here' : 'elsewhere';
      if (served) await keepWrapper(content, served);
      // One that couldn't be kept, as on a full device: nothing opens offline
      // until the next unlock online, rather than the old vault.
      if (await isOld()) await unlock.forgetVault();
      await unlock.forgetReplacedKeys().catch(() => {});
    });
    // Nor where someone else signed in meanwhile: what is kept is theirs.
    if (how === 'refused') throw new Error(sharingT()('vault.errors.lockedWhileOpening'));
    // Where another tab moved it first, it told them, and has the new vault open itself.
    if (how === 'here') await otherTabsLocked(tellKeysReplaced, TABS_LOCK_MS);
    moved();
  };
  return { marks, move, giveUp };
}

/**
 * `judgeUnlock` for the `wrapper` this device kept, opened with no answer
 * from the server. `replaced-here` where its keys are the ones this device
 * replaced itself, and no session with the new ones has opened here yet
 * (`replacedKeys`), so the rest of what it keeps opens with them alone
 * (#1948); not once the directory showed someone else's keys after its own.
 * `replaced-elsewhere` too where another tab has moved what is kept to newer
 * keys since the wrapper was read. Read in this order, as the anchor moves
 * only after the note is made, and the note goes only after the vault moved.
 */
async function judgeKept(
  vault: UnlockedVault,
  wrapper: Served['wrapper'],
): Promise<'ok' | 'replaced-here' | 'replaced-elsewhere' | 'rollback'> {
  const content = await keptContent();
  if (!content) return 'ok';
  const unlock = keptUnlock(content);
  const kept = await unlock.anchor();
  const replaced = await unlock.replacedKeys();
  const now = await unlock.vaultBefore();
  if (now && !sameKeyring(now.wrapper, wrapper)) return 'replaced-elsewhere';
  if (
    kept &&
    replaced &&
    sameKeys(replaced.to, kept.anchor) &&
    sameKeys(replaced.from, vault.identity.public)
  ) {
    return kept.successor ? 'replaced-elsewhere' : 'replaced-here';
  }
  const judged = replaceKeysOperations.judgeUnlock(kept, vault);
  // None kept any more: moved, where the new one couldn't be kept (`movingTo`), not an attack.
  return judged === 'rollback' && now === null ? 'replaced-elsewhere' : judged;
}

/**
 * The session of a vault whose keys this device replaced (`judgeKept`),
 * from what it kept alone: it sends the server nothing (`onReplacedKeys`), and is
 * never confirmed.
 * Nor does it write the marks, which the first session with the new keys seals
 * again, in another tab maybe: written after that, they would take its place.
 */
async function startReplaced(vault: UnlockedVault): Promise<ClientContext> {
  const [kept, content] = await Promise.all([keptMarks(), keptContent()]);
  const write = () => Promise.reject(new Error('These keys were replaced'));
  const ctx =
    kept &&
    content &&
    (await openKeptSession(readingApi, vault, {
      kept: { ...kept, write },
      content,
      vaultVersion: NO_VERSION,
    }));
  if (!ctx) throw new ApiError(0, 'network', 'Nothing kept here opens without the server');
  return ctx;
}

/**
 * A passphrase that didn't open the vault wrapper this device kept, with no
 * answer from the server: it may be from after a passphrase change made
 * elsewhere since `keptAt`.
 */
export class KeptWrapperRefused extends Error {
  readonly code = 'decrypt-failed';
  readonly keptAt: Date;
  constructor(keptAt: Date) {
    super('That didn’t unlock the vault this device kept');
    this.keptAt = keptAt;
    this.name = 'KeptWrapperRefused';
  }
}

/**
 * Open the vault with `secret` and start the session. Staged until the
 * session opens, and zeroed if anything fails before it does. A vault key
 * needs no Argon2id, so it unlocks right here rather than in a worker. With
 * no answer from the server, it opens against the wrapper this device kept,
 * and the session opens offline. `version` is the vault version a
 * remembered unlock was taken at, checked once the server answers. Nothing
 * opens while this browser signs out (`notSigningOut`), and what it keeps
 * for unlocking offline it keeps only while what's kept is that account's:
 * someone else may have signed in since the server was asked (#1723).
 */
export async function unlockWith(
  secret: VaultSecret,
  started: number,
  { version }: { version?: number } = {},
) {
  const crypto = secret.kind === 'vault-key' ? inlineVaultCrypto : workerVaultCrypto;
  // Locked since `started` (say, signed out while this ran): nothing opens,
  // and the keys it opened are overwritten, but none another page staged since.
  const lockedSince = () => vaultStore.epoch() !== started;
  const refused = () => new Error(sharingT()('vault.errors.lockedWhileOpening'));
  await notSigningOut();
  const content = await keptContent();
  // A wrapper of the same keyring, as after a passphrase change elsewhere,
  // is kept at once, as before; a new keyring only once it opened to keys
  // this device takes (section 4.6). Neither over a newer one kept since the
  // server was asked (`before`, #1886).
  const opened = await vaultWrapper(api, content, { keep: false });
  // A wrapper of a newer format, which may not say whose it is, is never kept.
  const { accountId } = opened.wrapper;
  if (content && !opened.keptAt && typeof accountId === 'string') {
    await whileKeptBy(accountId, async () => {
      const kept = await keptUnlock(content).vault();
      if (!kept || sameKeyring(kept.wrapper, opened.wrapper)) {
        await keepWrapper(content, opened);
      }
    });
  }
  const unlocked = await crypto
    .unlock({ wrapper: opened.wrapper, secret })
    .catch((error: unknown) => {
      // From the worker, the error keeps its code but not its class.
      const code = error instanceof Error && 'code' in error ? error.code : null;
      if (opened.keptAt && code === 'decrypt-failed') {
        throw new KeptWrapperRefused(new Date(opened.keptAt));
      }
      throw error;
    });
  // Before they are staged, which would wipe those another unlock staged since (#1694).
  if (lockedSince()) {
    zeroVault(unlocked);
    throw refused();
  }
  const vault = vaultStore.stage(unlocked);
  // Its own keys are zeroes: the vault locked, the page that asked was left,
  // or another staged keys since, as recovery does (#1676).
  const wiped = () => lockedSince() || !vaultStore.isStaged(vault);
  let ctx: ClientContext | null = null;
  try {
    // Never down from the keys this device last unlocked with, nor below keys
    // the directory showed replaced them (section 4.6).
    const judge = () =>
      opened.keptAt ? judgeKept(vault, opened.wrapper) : judgeOpened(vault, { online: true });
    const judged = await judge();
    const replaced = judged === 'replaced-here';
    if (judged !== 'ok' && !replaced) throw new KeysRefused(judged);
    const vaultVersion = replaced ? NO_VERSION : (version ?? opened.version);
    const starting = replaced
      ? startReplaced(vault)
      : startSession(vault, { vaultVersion, ...(!opened.keptAt && { served: opened }) });
    const started = await starting.catch((error: unknown) => {
      // Wiped keys open nothing, which says nothing of the key given (`noLongerOpens`).
      throw wiped() ? refused() : error;
    });
    ctx = started;
    // The server answered the session but not the wrapper: what that skipped is checked now.
    if (opened.keptAt && !started.unconfirmed) started.unconfirmed = { vaultVersion };
    // Another tab may have begun one meanwhile, which locks nothing here.
    await openUnlessSigningOut(() => {
      if (wiped()) throw refused();
      vaultStore.unlock(started, vault);
    });
    // Another tab may have moved what is kept to the new keys as this opened.
    // Only now: one that moves it from here on finds this vault open (`move`).
    if (opened.keptAt && (await judge()) !== judged) {
      const now = vaultStore.get();
      if (now.status === 'unlocked' && now.ctx === started) vaultStore.lock({ forget: false });
      throw new KeysRefused('replaced-elsewhere');
    }
    // The anchor stays at the new keys.
    if (replaced) return vault;
  } catch (error) {
    if (ctx) closeSession(ctx);
    vaultStore.dropStaged(vault);
    throw error;
  }
  await whileKeptBy(vault.accountId, () => keepAnchor(vault.identity.public)).catch(() => {});
  return vault;
}

/** The wrapper this device keeps now, or null: read before the server is asked (`keepWrapper`, #1886). */
export async function keptWrapper() {
  const content = await keptContent();
  return content ? keptUnlock(content).vaultBefore() : null;
}

/**
 * After the vault was made, or its passphrase changed (recovery), on this
 * device: keep its wrapper, so an offline unlock takes that passphrase.
 */
export async function keepChangedWrapper(changed: Parameters<typeof keepWrapper>[1]) {
  const content = await keptContent();
  if (content) await keepWrapper(content, changed);
}

/**
 * A vault that unlocked to keys this device won't open (section 4.6, **When
 * someone else rotated**): older than keys the directory showed replaced
 * them (`replaced-elsewhere`), so unlock with the new passphrase; or keys
 * that don't follow from the ones it last unlocked with (`rollback`), which
 * may be an attack.
 */
export class KeysRefused extends Error {
  readonly code: 'keys-replaced-elsewhere' | 'keys-rollback';
  constructor(kind: 'replaced-elsewhere' | 'rollback') {
    super(
      kind === 'rollback' ? 'These keys are older than this device’s' : 'Your keys were replaced',
    );
    this.code = kind === 'rollback' ? 'keys-rollback' : 'keys-replaced-elsewhere';
    this.name = 'KeysRefused';
  }
}

/**
 * `judgeUnlock` against what this device kept, and for keys newer than its
 * anchor, opened online, the directory's chain too: the anchor moves only
 * to keys a valid chain from it reaches (section 4.6). Offline, the wrapper
 * is the one this device kept, which never moved past keys it took.
 */
export async function judgeOpened(
  vault: UnlockedVault,
  { online }: { online: boolean },
): Promise<'ok' | 'replaced-elsewhere' | 'rollback'> {
  const kept = await keptAnchor();
  const judged = replaceKeysOperations.judgeUnlock(kept, vault);
  const at = vault.identity.public;
  if (
    judged !== 'ok' ||
    !kept ||
    kept.anchor.id !== at.id ||
    !online ||
    at.keyVersion <= kept.anchor.keyVersion
  ) {
    return judged;
  }
  const check = await replaceKeysOperations.checkKeys(quietApi, kept.anchor);
  return check.kind === 'replaced' && sameKeys(check.current, at) ? 'ok' : 'rollback';
}

/** The anchor this device kept, or null where it keeps nothing, which takes the server's word (A15). */
export async function keptAnchor() {
  const content = await keptContent();
  return content ? keptUnlock(content).anchor() : null;
}

/** Move the anchor to keys this device unlocked with or replaced its keys with. */
export async function keepAnchor(identity: UnlockedVault['identity']['public']) {
  const content = await keptContent();
  if (!content) return;
  // A successor recorded meanwhile, as by another tab's check, stays until
  // the anchor reaches it.
  const kept = await keptUnlock(content).anchor();
  const successor =
    kept?.successor &&
    kept.successor.id === identity.id &&
    identity.keyVersion < kept.successor.keyVersion
      ? kept.successor
      : null;
  await keptUnlock(content).keepAnchor({ anchor: identity, successor });
}

/**
 * `keepAnchor` for keys this device just replaced its own with, which it
 * notes: what it keeps opens offline with the old ones until a session with
 * the new has opened (`judgeKept`).
 */
export async function keepReplacedAnchor(identity: UnlockedVault['identity']['public']) {
  const content = await keptContent();
  if (!content) return;
  const unlock = keptUnlock(content);
  const before = await unlock.anchor();
  if (before && !sameKeys(before.anchor, identity)) {
    await unlock.keepReplacedKeys({ from: before.anchor, to: identity });
  }
  await keepAnchor(identity);
}

/**
 * Keep the hash of the rotation statement about to be sent, or forget it
 * once there is a definite answer (section 4.6): a reload in the middle of
 * the send then knows the statement the server shows as this device's own.
 */
export async function keepSentRotation(statementHash: string | null) {
  const content = await keptContent();
  if (!content) return;
  if (statementHash === null) await keptUnlock(content).forgetSentRotation();
  else await keptUnlock(content).keepSentRotation({ statementHash });
}

/**
 * Before anything kept is replaced or forgotten because the vault changed,
 * or a passphrase is asked for: what the directory says of the key this
 * device last unlocked with (`checkKeys`). A valid chain to keys it doesn't
 * hold is recorded beside the anchor, so the device opens nothing older
 * until it unlocks at those keys. With no answer, a successor recorded
 * before; null where nothing is kept or recorded.
 */
export async function checkKeptKeys(): Promise<replaceKeysOperations.KeysCheck | null> {
  const content = await keptContent();
  const kept = content && (await keptUnlock(content).anchor());
  if (!content || !kept) return null;
  // Only this account's person: identity IDs stay through rotations.
  const me = await keptUnlock(content).me();
  if (me?.identity && me.identity.id !== kept.anchor.id) return null;
  try {
    const sent = await keptUnlock(content).sentRotation();
    const check = await replaceKeysOperations.checkKeys(quietApi, kept.anchor, {
      sent: sent?.statementHash ?? null,
    });
    // Recorded only over the anchor it checked: another tab's rotation may
    // have moved it meanwhile.
    const now = await keptUnlock(content).anchor();
    if (check.kind === 'replaced' && check.own && now && sameKeys(now.anchor, kept.anchor)) {
      // This device's own rotation, landed while the tab that sent it
      // reloaded or left (#764): the anchor moves as if it had answered,
      // and the page asks for the new passphrase. First, the keys it came
      // from: the vault kept is still theirs (`judgeKept`).
      await keptUnlock(content).keepReplacedKeys({ from: now.anchor, to: check.current });
      await keptUnlock(content).keepAnchor({ anchor: check.current, successor: null });
      await keptUnlock(content).forgetSentRotation();
      tellKeysReplaced();
      return { kind: 'same' };
    }
    if (check.kind === 'replaced' && now && sameKeys(now.anchor, kept.anchor)) {
      const recorded = now.successor !== null && sameKeys(now.successor, check.current);
      await keptUnlock(content).keepAnchor({ ...now, successor: check.current });
      // The browser's other tabs hold the replaced keys: they lock, as after
      // a rotation in this browser, so none signs or seals with them.
      if (!recorded) tellKeysReplaced();
    }
    return check;
  } catch (error) {
    // Without a clear answer, what the device recorded before stands.
    if (kept.successor) return { kind: 'replaced', current: kept.successor, own: false };
    if (noAnswer(error)) return null;
    throw error;
  }
}

let restoring: Promise<void> | null = null;

/**
 * Remember the open vault's key in this browser for later visits, until a
 * lock, sign-out or passphrase change. Nothing if the vault locked meanwhile.
 */
export async function rememberOpenVault(vault: UnlockedVault) {
  const started = vaultStore.epoch();
  // Not confirmed yet, the version it unlocked against: the one served may be
  // from after a passphrase change its check is about to find.
  const now = vaultStore.get();
  const unlockedAt = now.status === 'unlocked' ? now.ctx.unconfirmed?.vaultVersion : undefined;
  // Offline, the version of the wrapper kept (ADR 0009, decision 5).
  const served = () =>
    api.call(vaultRoutes.getVault).catch(async (error: unknown) => {
      const content = noAnswer(error) ? await keptContent() : null;
      const kept = content && (await keptUnlock(content).vault());
      if (!kept) throw error;
      return kept;
    });
  const replaced = Number.isNaN(unlockedAt);
  const version = replaced ? null : (unlockedAt ?? (await served()).version);
  // Never over the unlock of someone who signed in in another tab meanwhile (#1918).
  await whileKeptBy(vault.accountId, async () => {
    if (vaultStore.epoch() !== started) return;
    // Keys this device replaced were opened against none (`NO_VERSION`): they
    // go by the vault kept, while it is still theirs.
    const at = version ?? (await replacedVersion(vault));
    if (at !== null) await rememberInBrowser(vault.accountId, vault.vaultKey, at);
  });
}

/** The version of the old vault kept, where `vault` is that one (`replacedKeys`), or null. */
async function replacedVersion(vault: UnlockedVault): Promise<number | null> {
  const content = await keptContent();
  if (!content) return null;
  const [kept, replaced] = await Promise.all([
    keptUnlock(content).vault(),
    keptUnlock(content).replacedKeys(),
  ]);
  return kept && replaced && sameKeys(replaced.from, vault.identity.public) ? kept.version : null;
}

/**
 * Open the vault this browser tab kept through a refresh, or the one this
 * browser remembers, if there is one for `accountId`. Otherwise the vault
 * stays locked, and opening a page asks.
 * Navigations while one runs share it: a second would stage over its keys.
 * Not once it locked for a sign-out in another tab, given up or not.
 */
export function restoreInTab(accountId: string): Promise<void> {
  if (lockedForSignOut()) return Promise.resolve();
  restoring ??= restore(accountId).finally(() => {
    restoring = null;
  });
  return restoring;
}

async function restore(accountId: string) {
  const started = vaultStore.epoch();
  const kept = await rememberedInTab(accountId).catch(() => null);
  if (!kept) return;
  const { vaultKey, version } = kept;
  try {
    // The passphrase changed since it was remembered: ask for the new one.
    // With no answer, that is checked once the server answers (ADR 0009,
    // decision 5). A vault this version can't unlock stays locked, and
    // unlocking asks to update; the key remembered says nothing about it.
    const served = version === undefined ? null : await servedVault();
    if (served && !unlocks(served.wrapper)) return;
    if (served !== null && served.version !== version) {
      // Keys replaced elsewhere keep what's remembered: the unlock page asks
      // whether the person did it (section 4.6).
      const check = await checkKeptKeys().catch(() => null);
      if (check && check.kind !== 'same') return;
      await forgetInBrowser(accountId, version);
      return;
    }
    await unlockWith({ kind: 'vault-key', vaultKey }, started, {
      ...(version !== undefined && { version }),
    });
  } catch (caught) {
    // A key that no longer opens this vault is no use to keep. Anything
    // else, such as the server being away, leaves it for the next load. Only
    // the copy tried goes: another tab may have remembered a newer one, or
    // the vault served be that of someone who signed in there (#1918).
    if (noLongerOpens(caught)) {
      await (version === undefined ? forgetCopy(accountId) : forgetInBrowser(accountId, version));
    }
  } finally {
    vaultKey.fill(0);
  }
}

/**
 * Whether a remembered unlock failed because its key no longer opens the
 * vault, so it is no use to keep. A vault in a format this version doesn't
 * unlock says nothing about the key: the app asks to update, and keeps it.
 */
export const noLongerOpens = (error: unknown): boolean =>
  error instanceof CryptoError && error.code !== 'unsupported-format';

// The vault on the server, or null with no answer.
async function servedVault() {
  try {
    return await api.call(vaultRoutes.getVault);
  } catch (error) {
    if (noAnswer(error)) return null;
    throw error;
  }
}

// Whether two wrappers seal the same keyring: a passphrase change leaves it as it was.
function sameKeyring(a: { format: number }, b: { format: number }): boolean {
  const keyring = (w: { format: number }) =>
    'keyring' in w && typeof w.keyring === 'object' && w.keyring !== null
      ? (w.keyring as { nonce?: unknown; ciphertext?: unknown })
      : null;
  const [x, y] = [keyring(a), keyring(b)];
  return x !== null && y !== null && x.nonce === y.nonce && x.ciphertext === y.ciphertext;
}
