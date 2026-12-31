import {
  createVault,
  generateIdentity,
  IdentityId,
  InstallationId,
  keptUnlock,
  TrustStore,
  type ClientContext,
} from '@wikistow/client';
import { FAST_KDF } from '@wikistow/client/testing';
import { AccountId, systemRoutes, vaultRoutes } from '@wikistow/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vite-plus/test';
import { meQuery } from '../src/api.ts';
import { forgetKept, keptStore } from '../src/data/kept-store.ts';
import { useConfirmSession } from '../src/vault/confirm.ts';
import { vaultStore } from '../src/vault/store.ts';

// Whose vault wrapper an offline unlock leaves for the next one, once the
// server answers it (`useConfirmSession`), with the browser's own store.

const SAM = '00000000-0000-4000-8000-000000001846';
const ALEX = '00000000-0000-4000-8000-000000001847';

/** Signed in on this device as `id`: what's kept is theirs from now on. */
async function signIn(id: string) {
  const account = {
    id,
    email: `${id}@example.test`,
    name: id,
    role: 'user',
    theme: 'system',
    language: 'system',
    languageChosenAt: null,
    avatar: null,
    listed: true,
  };
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
    Response.json({ account, session: { createdAt: '2026-12-30T00:00:00.000Z' }, identity: null }),
  );
  await new QueryClient().fetchQuery(meQuery);
}

let unmount = () => {};
afterEach(async () => {
  unmount();
  vaultStore.lock();
  vi.restoreAllMocks();
  await forgetKept();
});

for (const next of [null, ALEX]) {
  it(`keeps the wrapper served ${next ? 'over nobody else’s, once they signed in' : 'for the next offline unlock'} (#1846)`, async () => {
    await signIn(SAM);
    const { store } = await keptStore();
    const identity = generateIdentity({ kind: 'human', id: IdentityId.parse('sam') });
    const { wrapper, vault } = createVault({
      accountId: AccountId.parse(SAM),
      identity,
      passphrase: 'a passphrase of Sam’s',
      kdf: FAST_KDF,
    });
    const installationId = InstallationId.parse('test');
    let answer = () => {};
    const answered = new Promise<void>((resolve) => (answer = resolve));
    const asked: unknown[] = [];
    const ctx = {
      api: {
        call: async (route: unknown) => {
          asked.push(route);
          if (route === systemRoutes.installation) return { installationId, restore: null };
          if (route !== vaultRoutes.getVault) throw new TypeError('Offline again');
          await answered;
          return { wrapper, version: 1 };
        },
      },
      installationId,
      identity,
      trust: new TrustStore(installationId),
      contacts: { book: { mark: null }, pending: [] },
      keyring: { wipe() {} },
      revisions: { close() {} },
      spaces: new Map(),
      keptContent: { store, close() {} },
      unconfirmed: { vaultVersion: 1 },
    } as unknown as ClientContext;
    function Shown() {
      useConfirmSession();
      return null;
    }
    vaultStore.unlock(ctx, vault);
    const root = createRoot(document.createElement('div'));
    unmount = () => act(() => root.unmount());
    await act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <Shown />
        </QueryClientProvider>,
      ),
    );
    await expect.poll(() => asked).toContain(vaultRoutes.getVault);
    if (next) await signIn(next);
    answer();
    // It reads the contacts record once it is done with the wrapper.
    await expect.poll(() => asked.length).toBeGreaterThan(2);
    const kept = await keptUnlock(store).vault();
    expect(kept?.wrapper.accountId ?? null).toBe(next ? null : SAM);
  });
}
