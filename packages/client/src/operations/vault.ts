import {
  vaultRoutes,
  type AccountId,
  type ServedVaultWrapper,
  VaultWrapper,
  type VaultWrapperV1,
  type VaultWrapperV2,
} from '@wikistow/contracts';
import { ApiError, noAnswer, type ApiClient } from '../api/client.ts';
import type { KeptStore } from '../kept-store.ts';
import { keptUnlock, type KeptVault } from '../kept-unlock.ts';
import { generateIdentity, sameKeys, type PrivateIdentity } from '../identity.ts';
import { IdentityId, newId } from '../ids.ts';
import {
  changePassphrase,
  createRotatedVault,
  createVault,
  unlockVault,
  unlocks,
  type KdfParams,
  type UnlockedVault,
  type VaultSecret,
} from '../vault.ts';

/**
 * The slow, memory-hungry vault steps (Argon2id). Node calls them inline;
 * the browser supplies a Web Worker so the page never freezes.
 */
export type VaultCrypto = {
  create(input: { accountId: AccountId; passphrase: string; kdf?: KdfParams }): Promise<{
    identity: PrivateIdentity;
    wrapper: VaultWrapperV1;
    recoveryKey: string;
    vault: UnlockedVault;
  }>;
  unlock(input: { wrapper: ServedVaultWrapper; secret: VaultSecret }): Promise<UnlockedVault>;
  changePassphrase(input: {
    vault: UnlockedVault;
    wrapper: ServedVaultWrapper;
    passphrase: string;
    kdf?: KdfParams;
  }): Promise<VaultWrapper>;
  /**
   * A new vault for keys a person is replacing theirs with (section 4.6):
   * a new vault key, passphrase and recovery key, keeping `retired`.
   */
  rotate(input: {
    accountId: AccountId;
    identity: PrivateIdentity;
    retired: readonly PrivateIdentity[];
    passphrase: string;
    kdf?: KdfParams;
  }): Promise<{ wrapper: VaultWrapperV2; recoveryKey: string; vault: UnlockedVault }>;
};

export const inlineVaultCrypto: VaultCrypto = {
  async create({ accountId, passphrase, kdf }) {
    const identity = generateIdentity({ kind: 'human', id: newId(IdentityId) });
    return {
      identity,
      ...createVault({ accountId, identity, passphrase, ...(kdf ? { kdf } : {}) }),
    };
  },
  async unlock(input) {
    return unlockVault(input);
  },
  async changePassphrase({ vault, wrapper, passphrase, kdf }) {
    return changePassphrase({ vault, wrapper, passphrase, ...(kdf ? { kdf } : {}) });
  },
  async rotate({ kdf, ...input }) {
    return createRotatedVault({ ...input, ...(kdf ? { kdf } : {}) });
  },
};

/** A new identity and vault, made on this device but not yet registered. */
export type PreparedVault = Awaited<ReturnType<VaultCrypto['create']>>;

/**
 * Make the person's identity and vault. Show `recoveryKey` and have them
 * confirm they saved it, then `registerVault`. Keep the prepared vault until
 * registration succeeds: retrying with the same one is safe, and a fresh one
 * would come with a recovery key nobody saw.
 */
export function prepareVault({
  crypto,
  accountId,
  passphrase,
  kdf,
}: {
  crypto: VaultCrypto;
  accountId: AccountId;
  passphrase: string;
  kdf?: KdfParams;
}): Promise<PreparedVault> {
  return crypto.create({ accountId, passphrase, ...(kdf ? { kdf } : {}) });
}

/**
 * Store a prepared vault and its identity on the server. Safe to repeat.
 * Returns the wrapper stored and its version, which a device keeps to
 * unlock offline.
 */
export async function registerVault(
  api: ApiClient,
  prepared: PreparedVault,
): Promise<{ wrapper: VaultWrapperV1; version: number }> {
  const { version } = await api.call(vaultRoutes.createVault, {
    body: { identity: prepared.identity.public, wrapper: prepared.wrapper },
  });
  return { wrapper: prepared.wrapper, version };
}

/** Unlock with the passphrase or the recovery key. */
export async function openVault({
  api,
  crypto,
  secret,
}: {
  api: ApiClient;
  crypto: VaultCrypto;
  secret: VaultSecret;
}): Promise<UnlockedVault> {
  const { wrapper } = await api.call(vaultRoutes.getVault);
  return crypto.unlock({ wrapper, secret });
}

/**
 * The wrapper to unlock with (ADR 0009, decision 5): the server's, which is
 * kept in `kept` for unlocking offline (unless `keep` is false, for a caller
 * that keeps it once it opened), or, when the server doesn't answer,
 * the one kept, with when it was kept (`keptAt`). With none kept, the
 * server's failure stands. A served one comes with what was kept as the
 * server was asked (`before`), for `keepWrapper`.
 */
export async function vaultWrapper(
  api: ApiClient,
  kept: KeptStore | null,
  { keep = true }: { keep?: boolean } = {},
): Promise<Served & { keptAt: string | null }> {
  const before = kept && (await keptUnlock(kept).vault());
  try {
    const served: Served = { ...(await api.call(vaultRoutes.getVault)), before };
    if (kept && keep) await keepWrapper(kept, served);
    return { ...served, keptAt: null };
  } catch (error) {
    const found = kept && noAnswer(error) ? await keptUnlock(kept).vault() : null;
    if (!found) throw error;
    return found;
  }
}

/** A wrapper as the server answered, with what the device kept as it was asked, if it looked. */
type Served = {
  wrapper: ServedVaultWrapper;
  version: number;
  before?: KeptVault | null | undefined;
};

/**
 * Keep the wrapper the server serves now, for unlocking offline. Failing
 * only means an older one stays, as it does for a format this version
 * doesn't unlock, which would only ask to update offline too.
 *
 * With `before`, what the device kept as the server was asked, a slow answer
 * never takes the place of a newer wrapper kept since, as after a passphrase
 * change in another tab: offline, the old passphrase would open the vault
 * again, and the new one wouldn't (#1886). A lower version alone says
 * nothing: a server restored from a backup serves one in good faith, and as
 * nothing was kept since it was asked, it is kept, so the passphrase the
 * server now has opens the vault offline too.
 */
export async function keepWrapper(
  kept: KeptStore,
  { wrapper, version, before }: Served,
): Promise<void> {
  if (!unlocks(wrapper)) return;
  if (before !== undefined) {
    const now = await keptUnlock(kept).vault();
    if (now && now.version > version && !sameKept(now, before)) return;
  }
  return keptUnlock(kept)
    .keepVault({ wrapper, version, keptAt: new Date().toISOString() })
    .catch(() => {});
}

// Whether two are one wrapper kept, whenever each was: kept again, it is no newer.
const sameKept = (a: KeptVault, b: KeptVault | null): boolean =>
  a.version === b?.version && JSON.stringify(a.wrapper) === JSON.stringify(b.wrapper);

/**
 * Set a new passphrase, for example right after unlocking with the recovery
 * key. Only the passphrase wrapper changes; pages are not re-encrypted.
 * Returns the new wrapper and its version, which a device keeps to unlock
 * offline. `stale-vault-version` means the vault holds another change, not
 * this one; whether this one landed can't be told on `outcomeUnknown`.
 * `keptNow` reads what the device keeps, for `keepWrapper` to tell a later
 * change, kept while this one's answer was on its way (`before`).
 */
export async function changeVaultPassphrase({
  api,
  crypto,
  vault,
  passphrase,
  kdf,
  keptNow,
}: {
  api: ApiClient;
  crypto: VaultCrypto;
  vault: UnlockedVault;
  passphrase: string;
  kdf?: KdfParams;
  keptNow?: () => Promise<KeptVault | null>;
}): Promise<{ wrapper: VaultWrapper; version: number; before?: KeptVault | null }> {
  // The vault key as it is now, before anything waits: a lock meanwhile
  // zeroes the open vault's, and a wrap of zeroes would replace the
  // passphrase with one that opens nothing. A worker reads its input only
  // once it has started.
  const vaultKey = vault.vaultKey.slice();
  const held = { ...vault, vaultKey };
  try {
    const before = await keptNow?.();
    const { wrapper, version } = await api.call(vaultRoutes.getVault);
    // Only over the vault this one is: after keys were replaced meanwhile, a
    // passphrase wrap of this vault's key beside the new keyring would open
    // nothing (section 4.6). The vault key opens it at once, with no Argon2id.
    if (!sameVault(wrapper, held)) {
      throw new ApiError(409, 'stale-vault-version', 'Your vault changed on another device');
    }
    const next = await crypto.changePassphrase({
      vault: held,
      wrapper,
      passphrase,
      ...(kdf ? { kdf } : {}),
    });
    const replaced = await api
      .call(vaultRoutes.replaceVault, { body: { wrapper: next, expectedVersion: version } })
      .catch(async (error: unknown) => {
        if (!(error instanceof ApiError && error.code === 'stale-vault-version')) throw error;
        const landed = await landedAlready(api, next);
        if (!landed) throw error;
        return landed;
      });
    return { wrapper: next, version: replaced.version, ...(before !== undefined && { before }) };
  } finally {
    vaultKey.fill(0);
  }
}

/**
 * After `stale-vault-version`: the vault's version if it holds `sent`, or
 * null if it holds another wrapper. The change itself may have moved the
 * version: Android's HTTP client sends a request again by itself when the
 * connection drops before any answer, as a proxy may, and only the second
 * one's refusal arrives (#1774). Each wrap has a random salt and nonce, so a
 * match is this one. A vault that can't be read tells nothing, so that fails
 * as a lost answer does (`outcomeUnknown`), whatever refused it: signed out
 * since, the change may still have come first.
 */
async function landedAlready(
  api: ApiClient,
  { passphrase: sent }: VaultWrapper,
): Promise<{ version: number } | null> {
  const { wrapper, version } = await api.call(vaultRoutes.getVault).catch((cause: unknown) => {
    throw new ApiError(0, 'network', 'No telling whether the passphrase changed', {}, { cause });
  });
  // A format newer than this version knows isn't what it sent.
  const held = VaultWrapper.safeParse(wrapper).data?.passphrase;
  const same =
    held?.nonce === sent.nonce && held.ciphertext === sent.ciphertext && held.salt === sent.salt;
  return same ? { version } : null;
}

// Whether `wrapper` holds the same vault as `vault`: its keyring opens under
// that vault key, to the same keys.
function sameVault(wrapper: ServedVaultWrapper, vault: UnlockedVault): boolean {
  try {
    const opened = unlockVault({
      wrapper,
      secret: { kind: 'vault-key', vaultKey: vault.vaultKey },
      formats: [1, 2],
    });
    return sameKeys(opened.identity.public, vault.identity.public);
  } catch {
    return false;
  }
}
