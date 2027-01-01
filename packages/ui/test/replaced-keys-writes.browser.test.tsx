// A session on keys this browser replaced sends nothing (#1948), so what it
// changes waits on the device also while the app is online, until it locks:
// a task ticked while reading and a page renamed from a menu choose between
// the two themselves, rather than through the page writer.
import type { ClientContext, PageId, SpaceId } from '@wikistow/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vite-plus/test';

const here = vi.hoisted(() => ({
  /** Whether a tick was made with the app taken to be online. */
  ticks: [] as boolean[],
  renamed: [] as string[],
}));
vi.mock('@wikistow/client/reading-changes', async (original) => ({
  ...(await original<object>()),
  ticksOnDevice: async ({ online }: { online: () => boolean }) => {
    here.ticks.push(online());
    return { outcome: 'waiting' };
  },
}));
vi.mock('../src/page/page-rename-model.ts', async (original) => ({
  ...(await original<object>()),
  renameOnDevice: async (_ctx: unknown, _page: unknown, title: string) => {
    here.renamed.push(title);
    return { outcome: 'waiting' };
  },
}));
const { connection } = await import('../src/data/connection.ts');
const { useReadingQueue } = await import('../src/page/reading-changes.tsx');
const { PageRenameDialog } = await import('../src/shell/page-rename.tsx');
const { NO_VERSION } = await import('../src/vault/replaced.ts');
const { bareSession, openVault } = await import('./page-view.ts');

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const page = { spaceId: 's-home' as SpaceId, pageId: 'p-chores' as PageId };
let unmount = () => {};
afterEach(() => {
  unmount();
  here.ticks.length = 0;
  here.renamed.length = 0;
});

async function show(Shown: () => ReactNode) {
  const root = createRootRoute({ component: Shown });
  const router = createRouter({
    routeTree: root.addChildren([createRoute({ getParentRoute: () => root, path: '/' })]),
    history: createMemoryHistory(),
  });
  const container = document.createElement('div');
  document.body.append(container);
  const drawn = createRoot(container);
  unmount = () => {
    act(() => drawn.unmount());
    container.remove();
  };
  await act(async () =>
    drawn.render(
      <QueryClientProvider client={new QueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    ),
  );
}
const session = (vaultVersion: number): ClientContext => ({
  ...bareSession(),
  unconfirmed: { vaultVersion },
});

it.each([
  ['waits here on replaced keys', NO_VERSION, false],
  ['goes as ever in any other session opened offline', 1, true],
])('a task ticked as the server answers again %s', async (_, version, online) => {
  const ctx = session(version);
  expect(connection.get().online).toBe(true);
  let queue: ReturnType<typeof useReadingQueue> | null = null;
  await show(() => {
    queue = useReadingQueue(ctx, page, 'Chores');
    return null;
  });
  await act(async () => {
    queue!.add({ kind: 'task', offset: 0, line: '- [ ] dishes', checked: true });
    await queue!.flush();
  });
  expect(here.ticks).toEqual([online]);
});

it('a page renamed from a menu as the server answers again waits here on replaced keys', async () => {
  openVault(session(NO_VERSION));
  const info = { heads: { draftHead: 'd1', publishedHead: null } } as never;
  await show(() => (
    <PageRenameDialog page={page} title="Chores" info={info} open onOpenChange={() => {}} />
  ));
  await expect.poll(() => document.querySelector('#rename-title')).not.toBeNull();
  const input = document.querySelector<HTMLInputElement>('#rename-title')!;
  input.value = 'House work';
  await act(async () => input.form!.requestSubmit());
  await expect.poll(() => here.renamed).toEqual(['House work']);
});
