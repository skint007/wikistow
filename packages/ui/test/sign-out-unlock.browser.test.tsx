// While a sign-out is on its way, the vault stays locked in every tab: what
// is typed after unlocking again would be deleted with the rest of what's
// kept, once the server answers (#1649).
import type { UnlockedVault } from '@wikistow/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vite-plus/test';

// The person's vault, opened with any key, and a session that asks no server.
vi.mock('@wikistow/client', async (original) => {
  const client = await original<typeof import('@wikistow/client')>();
  const vault = () =>
    ({
      accountId: 'sam',
      vaultKey: new Uint8Array(32),
      identity: {
        public: { id: 'sam', keyVersion: 1 },
        boxSecretKey: new Uint8Array(32),
        signSecretKey: new Uint8Array(32),
      },
      retired: [],
    }) as unknown as UnlockedVault;
  return {
    ...client,
    vaultWrapper: async () => ({ wrapper: { format: 1 }, version: 1, keptAt: 1 }),
    inlineVaultCrypto: { ...client.inlineVaultCrypto, unlock: async () => vault() },
    openSession: async () => ({}),
    closeSession: () => {},
    replaceKeysOperations: { ...client.replaceKeysOperations, judgeUnlock: () => 'ok' },
  };
});
const { forgetKept } = await import('../src/data/kept-store.ts');
const { useSignOut } = await import('../src/shell/rail.tsx');
const { unlockWith } = await import('../src/vault/open.ts');
const { vaultMessage } = await import('../src/vault/messages.ts');
const { vaultStore } = await import('../src/vault/store.ts');

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vaultStore.lock();
  vi.restoreAllMocks();
  await forgetKept();
});

const unlock = () =>
  unlockWith({ kind: 'vault-key', vaultKey: new Uint8Array(32) }, vaultStore.epoch());

/** The app with Sign out, whose request the server answers only when told to. */
async function mount() {
  let answer: (response: Response) => void = () => {};
  const asked = vi.fn();
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    if (url.pathname !== '/api/auth/sign-out') return Response.json({});
    asked();
    return new Promise((resolve) => (answer = resolve));
  });
  const root = createRootRoute({ component: Outlet });
  function Home() {
    const { signOut, failed } = useSignOut();
    return (
      <>
        <button onClick={() => void signOut()}>Sign out</button>
        {failed && <p>Not signed out</p>}
      </>
    );
  }
  const home = createRoute({ getParentRoute: () => root, path: '/', component: Home });
  const signIn = createRoute({
    getParentRoute: () => root,
    path: '/sign-in',
    component: () => <p>Signed out</p>,
  });
  const router = createRouter({
    routeTree: root.addChildren([home, signIn]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  const container = document.createElement('div');
  document.body.append(container);
  const drawn = createRoot(container);
  await act(async () =>
    drawn.render(
      <QueryClientProvider client={new QueryClient()}>
        <RouterProvider router={router as never} />
      </QueryClientProvider>,
    ),
  );
  cleanups.push(async () => {
    // One left unanswered would hold the session turn from the next test's.
    await act(async () => answer(Response.json({ message: 'No' }, { status: 500 })));
    act(() => drawn.unmount());
    container.remove();
  });
  const press = () => act(async () => container.querySelector('button')!.click());
  return { container, press, asked, answer: (response: Response) => answer(response) };
}

it('keeps the vault locked until the server answers, and a failed one lets it open', async () => {
  const { container, press, asked, answer } = await mount();
  await unlock();
  await press();
  await expect.poll(() => asked.mock.calls.length).toBe(1);
  expect(vaultStore.get().status).toBe('locked');

  const refused: unknown = await unlock().catch((error: unknown) => error);
  expect(vaultMessage(refused)).toContain('signing out');
  expect(vaultStore.get().status).toBe('locked');

  await act(async () => answer(Response.json({ message: 'No' }, { status: 500 })));
  await expect.poll(() => container.textContent).toContain('Not signed out');
  await unlock();
  expect(vaultStore.get().status).toBe('unlocked');
});

it('keeps it locked while another tab signs out, and opens once that has ended', async () => {
  // The other tab: its lock is all this one sees of it.
  let end: () => void = () => {};
  const held = new Promise<void>((resolve) => (end = resolve));
  let other: Promise<unknown> = Promise.resolve();
  await new Promise<void>((resolve) => {
    other = navigator.locks.request('wikistow-signing-out', { mode: 'shared' }, () => {
      resolve();
      return held;
    });
  });
  cleanups.push(() => end());
  const refused: unknown = await unlock().catch((error: unknown) => error);
  expect(vaultMessage(refused)).toContain('signing out');
  expect(vaultStore.get().status).toBe('locked');
  end();
  await other;
  await unlock();
  expect(vaultStore.get().status).toBe('unlocked');
});

it('says so to the other tabs from before it counts what waits until it has ended', async () => {
  const { container, press, asked, answer } = await mount();
  const names = async () => (await navigator.locks.query()).held?.map(({ name }) => name) ?? [];
  let whileSaving: string[] = [];
  cleanups.push(
    vaultStore.guardLock(async () => {
      whileSaving = (await names()) as string[];
      return true;
    }),
  );
  await press();
  await expect.poll(() => asked.mock.calls.length).toBe(1);
  expect(whileSaving).toContain('wikistow-signing-out');
  expect(await names()).toContain('wikistow-signing-out');
  await act(async () => answer(Response.json({ success: true })));
  await expect.poll(() => container.textContent).toContain('Signed out');
  await expect.poll(names).not.toContain('wikistow-signing-out');
});
