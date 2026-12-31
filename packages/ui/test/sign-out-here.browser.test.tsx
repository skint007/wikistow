// The desktop app's Sign out on this computer, for a server that is gone:
// what is typed is saved on this device first, and counted in the warning
// before everything kept there is deleted (#1621).
import { memoryKeptStore } from '@wikistow/client';
import type { DesktopBridge } from '@wikistow/contracts';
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

// The app reads its bridge as it loads.
const bridge = vi.hoisted(() => {
  const given: { signOutHere?: () => Promise<void> } & Record<string, unknown> = {};
  window.wikistowDesktop = given as never;
  return given;
});
const { keptFor } = await import('../src/data/kept-store.ts');
const { useSignOut } = await import('../src/shell/rail.tsx');
const { vaultStore } = await import('../src/vault/store.ts');

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  vi.restoreAllMocks();
});

/** The app, with Sign out on this computer, over the desktop's folders in memory. */
async function mount() {
  const held = memoryKeptStore();
  const folders = { queue: held.queue, kept: held.items, unlock: held.items };
  type Folder = keyof typeof folders;
  const signedOut = vi.fn(async () => {});
  Object.assign(bridge, {
    secureStorage: async () => true,
    keptAccount: async () => ({ id: 'sam', name: 'Sam' }),
    keptItems: (folder: Folder) => folders[folder].list(),
    keptItem: (folder: Folder, name: string) => folders[folder].read(name),
    keepItem: (folder: Folder, name: string, sealed: Uint8Array) =>
      folders[folder].write(name, sealed),
    dropKeptItems: (folder: Folder, names: string[]) => folders[folder].remove(names),
    forgetVault: async () => {},
    signOutHere: signedOut,
  } satisfies Partial<Record<keyof DesktopBridge, unknown>>);
  const root = createRootRoute({ component: Outlet });
  function Home() {
    const { signOutHere } = useSignOut();
    return <button onClick={() => void signOutHere!()}>Sign out on this computer</button>;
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
  cleanups.push(() => {
    act(() => drawn.unmount());
    container.remove();
  });
  const press = () => act(async () => container.querySelector('button')!.click());
  return { held, signedOut, container, press };
}

it('saves what is typed before it asks, and a no leaves the vault open', async () => {
  const { held, signedOut, container, press } = await mount();
  // The editor's: offline, its save goes into the queue.
  cleanups.push(
    vaultStore.guardLock(async () => {
      await held.queue.write('eTyped', new Uint8Array([1]));
      return true;
    }),
  );
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  const open = vaultStore.epoch();
  await press();
  await expect.poll(() => confirm.mock.calls.length).toBe(1);
  expect(confirm.mock.calls[0]![0]).toContain('1 change you made offline');
  expect(vaultStore.epoch()).toBe(open);
  expect(signedOut).not.toHaveBeenCalled();
  expect(await held.queue.read('eTyped')).not.toBeNull();

  confirm.mockReturnValue(true);
  await press();
  await expect.poll(() => container.textContent).toContain('Signed out');
  expect(signedOut).toHaveBeenCalledOnce();
  expect(vaultStore.epoch()).toBe(open + 1);
});

it('asks rather than wait for a server that never answers a save', async () => {
  const { signedOut, container, press } = await mount();
  cleanups.push(vaultStore.guardLock(() => new Promise(() => {})));
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
  vi.useFakeTimers();
  cleanups.push(() => vi.useRealTimers());
  await press();
  expect(signedOut).not.toHaveBeenCalled();
  await act(() => vi.advanceTimersByTimeAsync(5_000));
  await vi.waitFor(() => expect(container.textContent).toContain('Signed out'));
  expect(confirm.mock.calls).toEqual([[expect.stringContaining('couldn’t be saved in time')]]);
  expect(signedOut).toHaveBeenCalledOnce();
});

it('never deletes what is another account’s, nor notes it as this one’s', async () => {
  const { held } = await mount();
  await held.queue.write('eSams', new Uint8Array([1]));
  const noted = vi.fn(async () => {});
  Object.assign(bridge, { keepKeptAccount: noted });
  await keptFor({ id: 'kim', name: 'Kim' });
  expect(await held.queue.read('eSams')).not.toBeNull();
  expect(noted).not.toHaveBeenCalled();
});
