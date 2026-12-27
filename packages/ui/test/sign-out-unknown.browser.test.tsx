// The warnings before signing out, or in as someone else, where the changes
// made offline can't be counted just now (#1599): both delete whatever there
// is, so the person is asked all the same.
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
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test';
import { changesNotSent, forgetKept, keptStore } from '../src/data/kept-store.ts';
import { Route as SignIn } from '../src/routes/sign-in.tsx';
import { useSignOut } from '../src/shell/rail.tsx';
import { vaultStore } from '../src/vault/store.ts';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const cleanups: (() => void)[] = [];
beforeEach(async () => {
  // A change of Sam's waiting, as the queue names it.
  const { store } = await keptStore();
  await store.keepAccount({ id: 'sam', name: 'Sam' });
  await store.queue.write('eAAAA', new Uint8Array([1]));
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  vi.restoreAllMocks();
  await forgetKept();
});

const unlisted = () =>
  vi.spyOn(IDBIndex.prototype, 'openKeyCursor').mockImplementation(() => {
    throw new Error('The database is busy');
  });

it('tells changes that can’t be counted from none', async () => {
  expect(await changesNotSent()).toEqual({ count: 1, name: 'Sam' });
  const busy = unlisted();
  expect(await changesNotSent()).toEqual({ count: null, name: 'Sam' });
  busy.mockRestore();
  // Whether anything is kept at all can't be told either.
  const listed = vi.spyOn(indexedDB, 'databases').mockRejectedValue(new Error('Busy'));
  expect(await changesNotSent()).toMatchObject({ count: null });
  listed.mockRestore();
  const { store } = await keptStore();
  await store.queue.remove(['eAAAA']);
  expect(await changesNotSent()).toBeNull();
  await forgetKept();
  expect(await changesNotSent()).toBeNull();
});

/** A browser that can't list its databases, as Firefox before 126 (#1648). */
function withoutList() {
  Object.defineProperty(indexedDB, 'databases', { value: undefined, configurable: true });
  cleanups.push(() => void Reflect.deleteProperty(indexedDB, 'databases'));
}
const made = async () => {
  const databases = await IDBFactory.prototype.databases.call(indexedDB);
  return databases.some(({ name }) => name === 'wikistow-kept');
};

it('counts them in a browser that can’t list its databases, and makes none to ask', async () => {
  withoutList();
  expect(await changesNotSent()).toEqual({ count: 1, name: 'Sam' });
  // After a sign-out, as the sign-in page asks.
  await forgetKept();
  expect(await made()).toBe(false);
  expect(await changesNotSent()).toBeNull();
  expect(await made()).toBe(false);
  // Kept again since, by this tab.
  const { store } = await keptStore();
  await store.queue.write('eAAAA', new Uint8Array([1]));
  expect(await changesNotSent()).toMatchObject({ count: 1 });
});

it('says it couldn’t check where such a browser can’t open it either', async () => {
  withoutList();
  const { store } = await keptStore();
  await store.account();
  vi.spyOn(indexedDB, 'open').mockImplementation(() => {
    throw new Error('The database is busy');
  });
  expect(await changesNotSent()).toEqual({ count: null, name: null });
});

it('makes none after a sign-out when asking failed just then', async () => {
  withoutList();
  await forgetKept();
  vi.spyOn(indexedDB, 'open').mockImplementationOnce(() => {
    throw new Error('The database is busy');
  });
  expect(await changesNotSent()).toEqual({ count: null, name: null });
  expect(await made()).toBe(false);
});

/** The app at `path`: a page with Sign out, and the sign-in page. */
async function mount(path: string) {
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRootRoute({ component: Outlet });
  function Home() {
    const { signOut } = useSignOut();
    return <button onClick={() => void signOut()}>Sign out</button>;
  }
  const home = createRoute({ getParentRoute: () => root, path: '/', component: Home });
  const signIn = createRoute({
    getParentRoute: () => root,
    path: '/sign-in',
    component: SignIn.options.component!,
  });
  const router = createRouter({
    routeTree: root.addChildren([home, signIn]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  const container = document.createElement('div');
  document.body.append(container);
  const drawn = createRoot(container);
  await act(async () =>
    drawn.render(
      <QueryClientProvider client={queries}>
        <RouterProvider router={router as never} />
      </QueryClientProvider>,
    ),
  );
  cleanups.push(() => {
    act(() => drawn.unmount());
    container.remove();
  });
  return container;
}

it('asks before signing out when it can’t count them, and stays if told to', async () => {
  const sent: string[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    sent.push(
      new URL(input instanceof Request ? input.url : String(input), location.href).pathname,
    );
    return Response.json({});
  });
  unlisted();
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  const container = await mount('/');
  await act(async () => container.querySelector('button')!.click());
  await expect.poll(() => confirm.mock.calls.length).toBe(1);
  expect(confirm.mock.calls[0]![0]).toContain('Couldn’t check whether all the changes');
  expect(sent).not.toContain('/api/auth/sign-out');
  const { store } = await keptStore();
  expect(await store.queue.read('eAAAA')).not.toBeNull();
});

it('counts what is typed once it is saved, and a no leaves the vault open (#1621)', async () => {
  const { store } = await keptStore();
  await store.queue.remove(['eAAAA']);
  // The editor's: its save gets no answer, so it goes into the queue.
  cleanups.push(
    vaultStore.guardLock(async () => {
      await store.queue.write('eTyped', new Uint8Array([1]));
      return true;
    }),
  );
  const sent: string[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    sent.push(
      new URL(input instanceof Request ? input.url : String(input), location.href).pathname,
    );
    return Response.json({});
  });
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  const open = vaultStore.epoch();
  const container = await mount('/');
  const press = () => act(async () => container.querySelector('button')!.click());
  await press();
  await expect.poll(() => confirm.mock.calls.length).toBe(1);
  expect(confirm.mock.calls[0]![0]).toContain('1 change you made offline');
  expect(vaultStore.epoch()).toBe(open);
  expect(sent).not.toContain('/api/auth/sign-out');
  expect(await store.queue.read('eTyped')).not.toBeNull();

  // Agreed, once: it signs out, and the change goes.
  confirm.mockReturnValue(true);
  await press();
  await expect.poll(() => container.textContent).toContain('Sign in');
  expect(confirm.mock.calls.length).toBe(2);
  expect(sent).toContain('/api/auth/sign-out');
  expect(await changesNotSent()).toBeNull();
});

it('says so before signing in as someone else', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({}));
  unlisted();
  const container = await mount('/sign-in');
  await expect
    .poll(() => container.textContent)
    .toContain('Couldn’t check whether this device has changes made offline');
});
