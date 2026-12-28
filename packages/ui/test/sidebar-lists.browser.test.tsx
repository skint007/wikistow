import {
  accountSettings,
  FolderId,
  newId,
  PageId,
  recentPages,
  SpaceId,
  type AccountSettingsChange,
  type Favourite,
} from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { copyRoutes } from '@wikistow/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it } from 'vite-plus/test';
import { userEvent } from 'vite-plus/test/browser/context';
import { connection } from '../src/data/connection.ts';
import { treeQuery } from '../src/data/queries.ts';
import type { Tree } from '../src/sharing/names.ts';
import { placeBefore } from '../src/shell/favourites.ts';
import { SidebarLists } from '../src/shell/sidebar-lists.tsx';
import { vaultStore } from '../src/vault/store.ts';
import { testSession } from './session.ts';

const HOME = newId(SpaceId);
const WORK = newId(SpaceId);
const [BREAD, PLAN, NOTES] = [newId(PageId), newId(PageId), newId(PageId)];
const RECIPES = newId(FolderId);

const named = (name: string) => ({
  opened: { kind: 'current', metadata: { name, extensions: {} } },
});
const treeOf = (
  name: string,
  pages: Record<string, PageId>,
  folders: Record<string, FolderId> = {},
) =>
  ({
    space: { role: 'owner', canPublish: true, metadata: named(name) },
    shares: [],
    folders: Object.entries(folders).map(([folder, id]) => ({
      id,
      parentId: null,
      metadata: named(folder),
    })),
    pages: Object.entries(pages).map(([title, id]) => ({
      id,
      parentId: null,
      title,
      emoji: null,
      icon: null,
      symbol: null,
    })),
  }) as unknown as Tree;

const page = (id: PageId, spaceId: SpaceId): Favourite => ({ kind: 'page', id, spaceId });

// Where the server says a page moved, by its old ID; and what it was asked.
let moved: Record<string, { spaceId: SpaceId; nodeId: PageId }> = {};
let asked: string[] = [];
let ctx: Awaited<ReturnType<typeof testSession>>['ctx'];
let queryClient: QueryClient;
let cleanup = () => {};

beforeEach(async () => {
  moved = {};
  asked = [];
  const session = await testSession(async (route, { params }) => {
    if (route !== copyRoutes.moved) throw new ApiError(0, 'network', 'No answer');
    asked.push(params!['nodeId']!);
    const place = moved[params!['nodeId']!];
    if (!place) throw new ApiError(404, 'not-found', 'Not found');
    return { kind: 'page', ...place };
  });
  ctx = session.ctx;
  vaultStore.unlock(ctx, session.vault);
  queryClient = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, retry: false } },
  });
});
afterEach(() => {
  cleanup();
  connection.heard();
  localStorage.clear();
});

const change = (wanted: AccountSettingsChange) => accountSettings(ctx).change(wanted);
const star = (favourite: Favourite) => change({ kind: 'favourite-add', favourite });
const seed = (spaceId: SpaceId, tree: Tree) =>
  queryClient.setQueryData(treeQuery(ctx, spaceId).queryKey, tree as never);

async function mount() {
  const rootRoute = createRootRoute({ component: Outlet });
  const pageRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/s/$spaceId/p/$pageId',
    component: SidebarLists,
  });
  const folderRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/s/$spaceId/f/$folderId',
    component: SidebarLists,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([pageRoute, folderRoute]),
    history: createMemoryHistory({ initialEntries: [`/s/${HOME}/p/${BREAD}`] }),
  });
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  root.render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  cleanup = () => {
    root.unmount();
    container.remove();
  };
  await router.load();
  return router;
}

const section = (title: string) =>
  [...document.querySelectorAll('section')].find(
    (each) => each.querySelector('h2')?.textContent === title,
  );
const rows = (title: string) => () =>
  [...(section(title)?.querySelectorAll('li a') ?? [])].map((row) => row.textContent);
const button = (label: string) => {
  const found = [...document.querySelectorAll<HTMLElement>('button, [role="menuitem"]')].find(
    (each) => (each.getAttribute('aria-label') ?? each.textContent) === label,
  );
  if (!found) throw new Error(`No ${label}`);
  return found;
};
const menuItems = () =>
  [...document.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent);
/** The item `label` of a row's menu, chosen with the keyboard alone. */
async function choose(row: string, label: string) {
  button(`Actions for ${row}`).focus();
  await userEvent.keyboard('{Enter}');
  await expect.poll(menuItems).toContain(label);
  // One at a time, each once the one before took the focus.
  const focused = () => document.activeElement?.textContent;
  for (const each of menuItems().slice(0, menuItems().indexOf(label) + 1)) {
    if (each !== menuItems()[0]) await userEvent.keyboard('{ArrowDown}');
    await expect.poll(focused).toBe(each);
  }
  await userEvent.keyboard('{Enter}');
  await expect.poll(menuItems).toEqual([]);
}

it('lists favourites and recent pages of any space as they are now, and takes no room with none', async () => {
  seed(HOME, treeOf('Home', { Bread: BREAD }, { Recipes: RECIPES }));
  seed(WORK, treeOf('Work', { Plan: PLAN }));
  const router = await mount();
  expect(document.querySelector('[data-region="sidebar.lists"]')).toBeNull();
  await star(page(PLAN, WORK));
  await star({ kind: 'folder', id: RECIPES, spaceId: HOME });
  await expect.poll(rows('Favourites')).toEqual(['PlanWork', '⭐Recipes']);
  expect(section('Recent')).toBeUndefined();
  await recentPages(ctx).opened({ spaceId: HOME, pageId: BREAD });
  await expect.poll(rows('Recent')).toEqual(['Bread']);
  expect(document.querySelector('[aria-current="page"]')?.textContent).toBe('Bread');
  // Renamed, by anyone.
  seed(WORK, treeOf('Work', { 'Plan B': PLAN }));
  await expect.poll(rows('Favourites')).toEqual(['Plan BWork', '⭐Recipes']);
  section('Favourites')!.querySelector<HTMLElement>('li:nth-child(2) a')!.click();
  await expect.poll(() => router.state.location.pathname).toBe(`/s/${HOME}/f/${RECIPES}`);
  button('Clear recent pages').click();
  await expect.poll(() => section('Recent')).toBeUndefined();
});

it('moves a favourite from the keyboard, keeps the focus on its row, and says where it is', async () => {
  seed(HOME, treeOf('Home', { Bread: BREAD, Notes: NOTES }));
  seed(WORK, treeOf('Work', {}));
  const gone = newId(PageId);
  for (const id of [BREAD, gone, NOTES]) await star(page(id, id === gone ? WORK : HOME));
  await mount();
  await expect.poll(rows('Favourites')).toEqual(['Bread', 'Notes']);
  await choose('Notes', 'Move up');
  await expect.poll(rows('Favourites')).toEqual(['Notes', 'Bread']);
  // The one not shown keeps its place after Bread.
  expect(
    accountSettings(ctx)
      .get()
      .favourites.map(({ id }) => id),
  ).toEqual([NOTES, BREAD, gone]);
  expect(section('Favourites')!.querySelector('[role="status"]')?.textContent).toBe(
    'Notes is now 1 of 2 in Favourites.',
  );
  await expect
    .poll(() => document.activeElement?.getAttribute('aria-label'))
    .toBe('Actions for Notes');
  await choose('Notes', 'Move down');
  await expect.poll(rows('Favourites')).toEqual(['Bread', 'Notes']);
  await choose('Notes', 'Remove from favourites');
  await expect.poll(rows('Favourites')).toEqual(['Bread']);
});

it('moves a favourite by dragging it', async () => {
  seed(HOME, treeOf('Home', { Bread: BREAD, Notes: NOTES, Plan: PLAN }));
  for (const id of [BREAD, NOTES, PLAN]) await star(page(id, HOME));
  await mount();
  await expect.poll(rows('Favourites')).toEqual(['Bread', 'Notes', 'Plan']);
  const items = [...section('Favourites')!.querySelectorAll('li')];
  const dataTransfer = new DataTransfer();
  const fire = (type: string, target: Element, half: 'top' | 'bottom') => {
    const { top, height, left } = target.getBoundingClientRect();
    const clientY = top + height * (half === 'top' ? 0.2 : 0.8);
    const init = { bubbles: true, cancelable: true, dataTransfer, clientX: left + 5, clientY };
    target.dispatchEvent(new DragEvent(type, init));
  };
  fire('dragstart', items[0]!, 'top');
  await expect.poll(() => items[0]!.className).toContain('opacity-50');
  // Just after itself is where it is: no line.
  fire('dragover', items[1]!, 'top');
  expect(document.querySelector('[data-drop-line]')).toBeNull();
  fire('dragover', items[2]!, 'bottom');
  await expect
    .poll(() => items[2]!.querySelector('[data-drop-line]')?.getAttribute('data-drop-line'))
    .toBe('bottom');
  fire('drop', items[2]!, 'bottom');
  await expect.poll(rows('Favourites')).toEqual(['Notes', 'Plan', 'Bread']);
});

it('follows a page to the space it moved to, and hides but keeps one that is gone or can’t be loaded', async () => {
  const there = newId(PageId);
  const deleted = newId(PageId);
  const closed = newId(SpaceId);
  moved = { [BREAD]: { spaceId: WORK, nodeId: there } };
  seed(HOME, treeOf('Home', { Notes: NOTES }));
  seed(WORK, treeOf('Work', { Bread: there }));
  const unloaded = page(newId(PageId), closed);
  for (const each of [page(BREAD, HOME), page(deleted, HOME), unloaded]) await star(each);
  await recentPages(ctx).opened({ spaceId: HOME, pageId: deleted });
  await recentPages(ctx).opened({ spaceId: HOME, pageId: BREAD });
  await mount();
  await expect.poll(rows('Favourites')).toEqual(['BreadWork']);
  await expect.poll(rows('Recent')).toEqual(['BreadWork']);
  expect(accountSettings(ctx).get().favourites).toEqual([
    page(there, WORK),
    page(deleted, HOME),
    unloaded,
  ]);
  // Its tree gave no answer, which says nothing of where it is.
  expect(asked.toSorted()).toEqual([BREAD, deleted].toSorted());
});

it('shows nothing of a space the person lost, whatever its tree had before', async () => {
  seed(WORK, treeOf('Work', { Plan: PLAN }));
  await star(page(PLAN, WORK));
  await mount();
  await expect.poll(rows('Favourites')).toEqual(['PlanWork']);
  await queryClient
    .fetchQuery({
      queryKey: treeQuery(ctx, WORK).queryKey,
      queryFn: () => Promise.reject(new ApiError(404, 'not-found', 'Not found')),
      staleTime: 0,
    })
    .catch(() => {});
  await expect.poll(rows('Favourites')).toEqual([]);
  expect(accountSettings(ctx).get().favourites).toHaveLength(1);
});

it('folds each section away, and this device remembers it', async () => {
  seed(HOME, treeOf('Home', { Bread: BREAD }));
  await star(page(BREAD, HOME));
  await recentPages(ctx).opened({ spaceId: HOME, pageId: BREAD });
  await mount();
  await expect.poll(rows('Favourites')).toEqual(['Bread']);
  button('Favourites').click();
  await expect.poll(rows('Favourites')).toEqual([]);
  expect(button('Favourites').getAttribute('aria-expanded')).toBe('false');
  cleanup();
  await mount();
  await expect.poll(rows('Recent')).toEqual(['Bread']);
  expect(rows('Favourites')()).toEqual([]);
});

it('shows five recent pages, then all of them', async () => {
  const pages = Object.fromEntries(
    Array.from({ length: 7 }, (_, i) => [`Page ${i}`, newId(PageId)]),
  );
  seed(HOME, treeOf('Home', pages));
  for (const id of Object.values(pages))
    await recentPages(ctx).opened({ spaceId: HOME, pageId: id });
  await mount();
  await expect.poll(rows('Recent')).toEqual([6, 5, 4, 3, 2].map((i) => `Page ${i}`));
  button('Show all 7').click();
  await expect.poll(() => rows('Recent')().length).toBe(7);
});

it('places a favourite among all of them, those not shown too', () => {
  const [a, b, c, d] = [BREAD, PLAN, NOTES, newId(PageId)];
  const all = [a, b, c, d].map((id) => ({ id }));
  expect(placeBefore(all, d, a)).toBe(null);
  expect(placeBefore(all, d, c)).toBe(b);
  expect(placeBefore(all, a, c)).toBe(b);
  expect(placeBefore(all, a, null)).toBe(d);
});
