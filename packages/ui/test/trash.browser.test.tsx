import type { ClientContext, SpaceId, trashOperations, UnlockedVault } from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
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
import { page as screen } from 'vite-plus/test/browser/context';
import { spacesQuery, trashQuery } from '../src/data/queries.ts';
import { Route as TrashRoute } from '../src/routes/_app/_vault/trash.tsx';
import { vaultStore } from '../src/vault/store.ts';

// Empty trash on the web's Trash (#1288): it names what was listed as it
// asked, so what another owner deletes while the question is open stays.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const server = vi.hoisted(() => ({
  trash: [] as unknown[],
  empty: null as null | ((trashIds: readonly string[]) => Promise<number>),
}));
vi.mock('@wikistow/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@wikistow/client')>();
  return {
    ...actual,
    trashOperations: {
      ...actual.trashOperations,
      loadTrash: async () => server.trash,
      emptyTrash: (_ctx: unknown, trashIds: readonly string[]) => server.empty!(trashIds),
    },
  };
});

const HOME = 's-home' as SpaceId;
const WORK = 's-work' as SpaceId;
const item = (trashId: string, spaceId: SpaceId): trashOperations.TrashEntry => ({
  trashId,
  spaceId,
  nodeId: `node-${trashId}` as never,
  kind: 'page',
  deletedAt: '2026-12-20T09:00:00.000Z',
  deletedBy: 'Sam',
  title: `Page ${trashId}`,
  emoji: null,
});

const ctx = { api: { call: () => new Promise(() => {}) } } as unknown as ClientContext;
vaultStore.unlock(ctx, { accountId: 'account' } as unknown as UnlockedVault);
let emptied: (readonly string[])[];
beforeEach(() => {
  emptied = [];
  server.empty = async (trashIds) => {
    emptied.push(trashIds);
    return trashIds.length;
  };
});

const unmounts: (() => void)[] = [];
afterEach(() => {
  for (const unmount of unmounts.splice(0)) unmount();
});

async function mount() {
  const queries = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  queries.setQueryData(spacesQuery(ctx).queryKey, [] as never);
  const rootRoute = createRootRoute({ component: Outlet });
  const shown = TrashRoute.update({
    id: '/trash',
    path: '/trash',
    getParentRoute: () => rootRoute,
  } as never);
  const router = createRouter({
    routeTree: rootRoute.addChildren([shown as never]),
    history: createMemoryHistory({ initialEntries: ['/trash'] }),
  });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <QueryClientProvider client={queries}>
        <RouterProvider router={router as never} />
      </QueryClientProvider>,
    ),
  );
  unmounts.push(() => {
    act(() => root.unmount());
    container.remove();
  });
  const deletedMeanwhile = (entry: trashOperations.TrashEntry) =>
    act(async () => {
      server.trash = [entry, ...server.trash];
      await queries.invalidateQueries({ queryKey: trashQuery(ctx).queryKey });
    });
  return { deletedMeanwhile };
}

const yes = () => screen.getByRole('dialog').getByRole('button', { name: 'Delete for good' });

it('empties what was listed as it asked, not what was deleted meanwhile', async () => {
  server.trash = [item('a', HOME), item('b', WORK)];
  const { deletedMeanwhile } = await mount();
  await screen.getByRole('button', { name: 'Empty trash' }).click();
  await expect.element(yes()).toBeVisible();
  await deletedMeanwhile(item('c', HOME));
  // The list shows it behind the question, which still names what it did.
  await expect.element(screen.getByText('Page c')).toBeInTheDocument();
  await yes().click();
  await expect.element(screen.getByText('Deleted 2 items for good.')).toBeVisible();
  expect(emptied).toEqual([['a', 'b']]);
});

it('empties one space of only its own', async () => {
  server.trash = [item('a', HOME), item('b', WORK), item('c', WORK)];
  await mount();
  await screen.getByRole('button', { name: 'Empty this space’s trash' }).nth(1).click();
  await yes().click();
  await expect.element(screen.getByText('Deleted 2 items for good.')).toBeVisible();
  expect(emptied).toEqual([['b', 'c']]);
});

it('says a server from before this needs an update', async () => {
  server.trash = [item('a', HOME)];
  server.empty = async () => {
    throw new ApiError(400, 'invalid-request', 'Invalid body');
  };
  await mount();
  await screen.getByRole('button', { name: 'Empty trash' }).click();
  await yes().click();
  await expect.element(screen.getByText(/^This server needs an update/)).toBeVisible();
});
