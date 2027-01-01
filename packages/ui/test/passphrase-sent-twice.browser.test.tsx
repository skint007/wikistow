// A passphrase change refused as the vault moved may be the very one that
// moved it, sent twice on its way (#1774): until the vault is read again,
// nobody can tell, and a lock waits for that. The journey through a lock is
// in apps/web/e2e/passphrase-change.spec.ts.
import type { ClientContext, UnlockedVault } from '@wikistow/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vite-plus/test';

const steps = vi.hoisted(() => ({
  /** After the refusal, as the vault is read again. */
  read: async (): Promise<object> => ({}),
}));
vi.mock('@wikistow/client', async (original) => {
  const client = await original<typeof import('@wikistow/client')>();
  return {
    ...client,
    closeSession: () => {},
    keepWrapper: async () => {},
    confirmNewPassphrase: async () => ({ value: 'a passphrase' }),
    // Its write is refused, then it looks (packages/client/test/vault.test.ts).
    changeVaultPassphrase: async ({ api }: { api: import('@wikistow/client/api').ApiClient }) => {
      await api.call(vaultRoutes.replaceVault, { body: {} as never }).catch(() => {});
      return steps.read();
    },
  };
});
const { ApiError } = await import('@wikistow/client/api');
const { vaultRoutes } = await import('@wikistow/contracts');
const { api, meQuery } = await import('../src/api.ts');
const { ReauthProvider } = await import('../src/auth/reauth.tsx');
const { OneOpen, SettingsCard } = await import('../src/settings/rows.tsx');
const { ChangePassphrase } = await import('../src/settings/vault.tsx');
const { passphraseOutcome } = await import('../src/vault/passphrase-outcome.ts');
const { vaultStore } = await import('../src/vault/store.ts');

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const unmounts: (() => void)[] = [];
afterEach(() => {
  for (const unmount of unmounts.splice(0)) unmount();
  passphraseOutcome.settled('sam');
  vaultStore.lock();
  vi.restoreAllMocks();
});
const said = () => passphraseOutcome.get('sam');

/** The form sent, its write refused as the vault moved, and the read after it under way. */
async function refused(ctx = {} as ClientContext) {
  let tell!: { is: (changed: object) => void; fails: (error: unknown) => void };
  const reading = new Promise<object>((is, fails) => (tell = { is, fails }));
  const read = vi.fn(() => reading);
  steps.read = read;
  // The form's send is the module's: one left under way would stop the next test's.
  unmounts.push(() => tell.is({ wrapper: { format: 1 }, version: 2 }));
  vi.spyOn(api, 'call').mockImplementation(async (route) => {
    if ((route as unknown) === vaultRoutes.replaceVault)
      throw new ApiError(409, 'stale-vault-version', 'Stale vault version');
    throw new ApiError(0, 'network', 'No answer');
  });
  vaultStore.unlock(ctx, {
    accountId: 'sam',
    vaultKey: new Uint8Array(32),
    identity: { boxSecretKey: new Uint8Array(32), signSecretKey: new Uint8Array(32) },
    retired: [],
  } as unknown as UnlockedVault);
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, retry: false } },
  });
  client.setQueryData(meQuery.queryKey, { account: { id: 'sam' } } as never);
  const root = createRootRoute({
    component: () => (
      <ReauthProvider>
        <OneOpen>
          <SettingsCard>
            <ChangePassphrase />
          </SettingsCard>
        </OneOpen>
      </ReauthProvider>
    ),
  });
  const router = createRouter({
    routeTree: root.addChildren([createRoute({ getParentRoute: () => root, path: '/' })]),
    history: createMemoryHistory({ initialEntries: ['/#change-passphrase'] }),
  });
  const container = document.createElement('div');
  document.body.prepend(container);
  const react = createRoot(container);
  await act(async () =>
    react.render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    ),
  );
  unmounts.push(() => {
    act(() => react.unmount());
    container.remove();
  });
  await expect.poll(() => container.querySelector('form')).not.toBeNull();
  const form = container.querySelector('form')!;
  for (const input of form.querySelectorAll('input')) input.value = 'a passphrase';
  await act(async () => form.requestSubmit());
  await expect.poll(() => read.mock.calls.length).toBe(1);
  return { container, tell };
}

it('has a lock wait for the read, and says the change that landed is made', async () => {
  const { tell } = await refused();
  expect(said()).toBe('unknown');
  let locked = false;
  const locking = vaultStore.requestLock().then((done) => (locked = done));
  await new Promise((resolve) => setTimeout(resolve));
  expect(locked).toBe(false);
  await act(async () => {
    tell.is({ wrapper: { format: 1 }, version: 2 });
    await locking;
  });
  expect(locked).toBe(true);
  expect(said()).toBe('changed');
});

it('keeps that nobody can tell when the vault can’t be read', async () => {
  const { container, tell } = await refused();
  // Already, so a tab closed now leaves it said.
  expect(said()).toBe('unknown');
  await act(async () => tell.fails(new ApiError(0, 'network', 'No answer')));
  await expect.poll(() => container.textContent).toContain('can’t tell whether');
  expect(said()).toBe('unknown');
});

it('says nothing changed, and keeps nothing, when the vault holds another change', async () => {
  const { container, tell } = await refused();
  await act(async () =>
    tell.fails(new ApiError(409, 'stale-vault-version', 'Stale vault version')),
  );
  await expect.poll(() => container.textContent).toContain('so your passphrase didn’t change');
  expect(said()).toBeNull();
});

it.each([
  ['goes on as confirmed at the new version', 1, 2],
  ['is never confirmed on keys this device replaced (#1948)', NaN, NaN],
])('a session opened offline %s once its change landed', async (_, before, after) => {
  const ctx = { unconfirmed: { vaultVersion: before } } as ClientContext;
  const { container, tell } = await refused(ctx);
  await act(async () => tell.is({ wrapper: { format: 1 }, version: 2 }));
  await expect.poll(() => container.querySelector('[role=status]')?.textContent).toMatch(/changed/);
  expect(ctx.unconfirmed?.vaultVersion).toBe(after);
});
