// The vault wrapper this browser keeps for unlocking offline, where the
// server's answer to an unlock is slow (#1886). Over the browser's own store.
import type { ServedVaultWrapper } from '@wikistow/client';
import { afterEach, expect, it, vi } from 'vite-plus/test';

vi.mock('@wikistow/client', async (original) => ({
  ...(await original<typeof import('@wikistow/client')>()),
  // The session is another matter: only the vault opens here.
  openSession: async () => ({ contacts: {}, trust: {} }),
  closeSession: () => {},
}));

const {
  AccountId,
  changePassphrase,
  createVault,
  generateIdentity,
  IdentityId,
  keepWrapper,
  keptUnlock,
  newId,
} = await import('@wikistow/client');
const { FAST_KDF } = await import('@wikistow/client/testing');
const { vaultRoutes } = await import('@wikistow/contracts');
const { api } = await import('../src/api.ts');
const { forgetKept, keptStore } = await import('../src/data/kept-store.ts');
const { keepChangedWrapper, unlockWith } = await import('../src/vault/open.ts');
const { vaultStore } = await import('../src/vault/store.ts');

const accountId = newId(AccountId);
const made = createVault({
  accountId,
  identity: generateIdentity({ id: newId(IdentityId), kind: 'human' }),
  passphrase: 'the first',
  kdf: FAST_KDF,
});
const first = { wrapper: made.wrapper as ServedVaultWrapper, version: 1 };
const second = {
  wrapper: changePassphrase({
    vault: made.vault,
    wrapper: made.wrapper,
    passphrase: 'the second',
    kdf: FAST_KDF,
  }) as ServedVaultWrapper,
  version: 2,
};

afterEach(async () => {
  vaultStore.lock();
  vi.restoreAllMocks();
  await forgetKept();
});

/** Unlock online in a browser that keeps `kept`, served `first` once `meanwhile` is done; the version kept after. */
async function keptAfterUnlock(kept: typeof first, meanwhile: () => Promise<void>) {
  const { store } = await keptStore();
  await store.keepAccount({ id: accountId, name: 'Sam' });
  await keepWrapper(store, kept);
  const { call } = api;
  vi.spyOn(api, 'call').mockImplementation((async (route: unknown, input: never) => {
    if (route !== vaultRoutes.getVault) return call(route as never, input);
    await meanwhile();
    return first;
  }) as never);
  await unlockWith(
    { kind: 'vault-key', vaultKey: made.vault.vaultKey.slice() },
    vaultStore.epoch(),
  );
  expect(vaultStore.get().status).toBe('unlocked');
  return (await keptUnlock(store).vault())?.version;
}

it('keeps the wrapper of a passphrase change another tab made while the answer was slow', async () => {
  expect(await keptAfterUnlock(first, () => keepChangedWrapper(second))).toBe(2);
});

it('keeps the wrapper of a server restored from a backup, though its version is lower', async () => {
  expect(await keptAfterUnlock(second, async () => {})).toBe(1);
});
