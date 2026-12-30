// Recovery with a new passphrase whose answer is lost (#1788): the page says
// the new one may already work, and it is kept for the unlock page to say.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vite-plus/test';

const SAM = vi.hoisted(() => '018f3f0a-0000-7000-8000-000000000001');
const ME = {
  account: {
    id: SAM,
    email: 'sam@example.com',
    name: 'Sam',
    role: 'user' as const,
    theme: 'system' as const,
    language: 'system' as const,
    languageChosenAt: null,
    avatar: null,
    listed: true,
  },
  session: { createdAt: '2026-12-30T00:00:00.000Z' },
  identity: { id: '018f3f0a-0000-7000-8000-000000000002', keyVersion: 1 },
};
const steps = vi.hoisted(() => ({ session: async (): Promise<object> => ({}) }));
// The person's vault, opened with any recovery key, and a session that asks no server.
vi.mock('@wikistow/client', async (original) => {
  const client = await original<typeof import('@wikistow/client')>();
  const { vaultRoutes } = await import('@wikistow/contracts');
  return {
    ...client,
    openSession: () => steps.session(),
    closeSession: () => {},
    keepWrapper: async () => {},
    replaceKeysOperations: { ...client.replaceKeysOperations, judgeUnlock: () => 'ok' },
    confirmNewPassphrase: async () => ({ value: 'a passphrase' }),
    openVault: async () => ({
      accountId: SAM,
      vaultKey: new Uint8Array(32).fill(1),
      identity: {
        public: {
          id: '018f3f0a-0000-7000-8000-000000000002',
          kind: 'human',
          keyVersion: 1,
          boxPublicKey: 'A'.repeat(43),
          signPublicKey: 'A'.repeat(43),
        },
        boxSecretKey: new Uint8Array(32),
        signSecretKey: new Uint8Array(32),
      },
      retired: [],
    }),
    // Reads the vault, then writes it (packages/client/test/vault.test.ts).
    changeVaultPassphrase: async ({ api }: { api: import('@wikistow/client/api').ApiClient }) => {
      await api.call(vaultRoutes.getVault);
      return api.call(vaultRoutes.replaceVault, { body: {} as never });
    },
  };
});
const { ApiError } = await import('@wikistow/client/api');
const { vaultRoutes } = await import('@wikistow/contracts');
const { api, meQuery } = await import('../src/api.ts');
const { ReauthProvider } = await import('../src/auth/reauth.tsx');
const { forgetKept, meKeeper } = await import('../src/data/kept-store.ts');
const { Route: Recover } = await import('../src/routes/_app/vault/recover.tsx');
const { signedInAs } = await import('../src/vault/account-switch.ts');
const { passphraseOutcome } = await import('../src/vault/passphrase-outcome.ts');
const { vaultStore } = await import('../src/vault/store.ts');

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const lost = () => new ApiError(0, 'network', 'No answer');
const said = () => passphraseOutcome.get(SAM);
const cleanups: (() => void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  passphraseOutcome.settled(SAM);
  steps.session = async () => ({});
  vaultStore.lock();
  vi.restoreAllMocks();
  await forgetKept();
});

/** Recovery past its recovery key, with what the server answers to the vault's read and write. */
async function recovering({
  read = async () => ({}),
  write,
}: {
  read?: () => Promise<object>;
  write: () => Promise<object>;
}) {
  vi.spyOn(api, 'call').mockImplementation(async (route) => {
    if ((route as unknown) === vaultRoutes.replaceVault) return (await write()) as never;
    if ((route as unknown) === vaultRoutes.getVault) return (await read()) as never;
    return ME as never;
  });
  const root = createRootRoute({ component: Outlet });
  const page = (path: string, component: () => ReactNode) =>
    createRoute({ getParentRoute: () => root, path, component });
  const router = createRouter({
    routeTree: root.addChildren([
      page('/', () => <p>Home</p>),
      page('/vault/recover', Recover.options.component as () => ReactNode),
      page('/vault/unlock', () => <p>Unlock page</p>),
    ]),
    history: createMemoryHistory({ initialEntries: ['/vault/recover'] }),
  });
  signedInAs(SAM);
  await (
    await meKeeper()
  )(ME as never);
  const queries = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, retry: false } },
  });
  queries.setQueryData(meQuery.queryKey, ME as never);
  const container = document.createElement('div');
  document.body.append(container);
  const drawn = createRoot(container);
  await act(async () =>
    drawn.render(
      <QueryClientProvider client={queries}>
        <ReauthProvider>
          <RouterProvider router={router as never} />
        </ReauthProvider>
      </QueryClientProvider>,
    ),
  );
  cleanups.push(() => {
    act(() => drawn.unmount());
    container.remove();
  });
  const submit = async () => {
    const form = container.querySelector('form')!;
    form.noValidate = true;
    for (const input of form.querySelectorAll('input')) input.value = 'AAAA';
    await act(async () => form.requestSubmit());
  };
  await submit();
  await expect.poll(() => container.querySelector('#recovery-key')).toBeNull();
  return { container, submit };
}

it('says the new passphrase may already work, keeps that, and saves it again from there', async () => {
  let answers = 0;
  const { container, submit } = await recovering({
    write: async () => {
      if (++answers === 1) throw lost();
      return { version: 2 };
    },
  });
  await submit();
  await expect.poll(() => container.textContent).toContain('it may already open your vault');
  expect(said()).toBe('unknown');
  await submit();
  await expect.poll(() => vaultStore.get().status).toBe('unlocked');
  // They know which passphrase it is now.
  expect(said()).toBeNull();
});

it('goes on saying so beside what stops the next try', async () => {
  let reads = 0;
  const { container, submit } = await recovering({
    read: async () => {
      if (++reads > 1) throw lost();
      return {};
    },
    write: async () => {
      throw lost();
    },
  });
  await submit();
  await expect.poll(() => container.querySelectorAll('[role=alert]').length).toBe(1);
  // Offline still: this one doesn't get as far as the change.
  await submit();
  await expect.poll(() => container.querySelectorAll('[role=alert]').length).toBe(2);
  expect(container.textContent).toContain('it may already open your vault');
  expect(said()).toBe('unknown');
});

it('goes to the unlock page, which says it changed, where the vault can’t open after', async () => {
  steps.session = async () => Promise.reject(lost());
  const { container, submit } = await recovering({ write: async () => ({ version: 2 }) });
  await submit();
  await expect.poll(() => container.textContent).toContain('Unlock page');
  expect(said()).toBe('changed');
});

it('says it changed to a lock that waited for it, though the vault opened meanwhile', async () => {
  let answer = (_: object) => {};
  const { submit } = await recovering({
    write: () => new Promise((resolve) => (answer = resolve)),
  });
  await submit();
  await expect.poll(said).toBe('unknown');
  // As a sign-out does.
  const locking = vaultStore.requestLock();
  await act(async () => {
    answer({ version: 2 });
    await locking;
  });
  expect(said()).toBe('changed');
});

it('keeps that nobody can tell from when it goes, for a page left or loaded again meanwhile', async () => {
  let answer = (_: object) => {};
  const { submit } = await recovering({
    write: () => new Promise((resolve) => (answer = resolve)),
  });
  await submit();
  await expect.poll(said).toBe('unknown');
  // Left, which wipes the keys, before the server answers: then the unlock page says it changed.
  vaultStore.dropStaged();
  await act(async () => answer({ version: 2 }));
  await expect.poll(said).toBe('changed');
  expect(vaultStore.get().status).toBe('locked');
});

it('goes to the unlock page, which says it, where a lock wiped the keys meanwhile', async () => {
  let fail = (_: Error) => {};
  const { container, submit } = await recovering({
    write: () => new Promise((_, reject) => (fail = reject)),
  });
  await submit();
  await expect.poll(said).toBe('unknown');
  await act(async () => vaultStore.lock());
  await act(async () => fail(lost()));
  await expect.poll(() => container.textContent).toContain('Unlock page');
  expect(said()).toBe('unknown');
});

it.each([
  ['refuses it', async () => ({}), new ApiError(429, 'rate-limited', 'Slow down')],
  ['can’t be reached before it goes', async () => Promise.reject(lost()), null],
])('says nothing of a new passphrase where the server %s', async (_, read, refusal) => {
  const { container, submit } = await recovering({
    read,
    write: async () => {
      throw refusal ?? new Error('Never asked');
    },
  });
  await submit();
  await expect.poll(() => container.querySelector('[role=alert]')).not.toBeNull();
  expect(container.textContent).not.toContain('it may already open your vault');
  expect(said()).toBeNull();
});
