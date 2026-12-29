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
import { copyRoutes, structureRoutes } from '@wikistow/contracts';
import {
  focusManager,
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test';
import { userEvent } from 'vite-plus/test/browser/context';
import { connection } from '../src/data/connection.ts';
import { treeQuery } from '../src/data/queries.ts';
import type { Tree } from '../src/sharing/names.ts';
import { FavoritesPage, RecentPage } from '../src/shell/listed-pages.tsx';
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
// The spaces whose tree the server was asked for.
let trees: string[] = [];
let ctx: Awaited<ReturnType<typeof testSession>>['ctx'];
let queryClient: QueryClient;
let cleanup = () => {};

beforeEach(async () => {
  moved = {};
  asked = [];
  trees = [];
  const session = await testSession(async (route, { params }) => {
    if (route === structureRoutes.tree) trees.push(params!['spaceId']!);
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

/** The page `at`, in an app that also has a page's and a folder's addresses. */
async function mount(at: 'favorites' | 'recent' = 'favorites') {
  const rootRoute = createRootRoute({ component: Outlet });
  const route = (path: string, component: () => ReactNode) =>
    createRoute({ getParentRoute: () => rootRoute, path, component });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      route('/favorites', FavoritesPage),
      route('/recent', RecentPage),
      route('/s/$spaceId/p/$pageId', () => null),
      route('/s/$spaceId/f/$folderId', () => null),
    ]),
    history: createMemoryHistory({ initialEntries: [`/${at}`] }),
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

const rows = () => [...document.querySelectorAll('li a')].map((row) => row.textContent);
const text = () => document.querySelector('section')?.textContent ?? '';
const NO_FAVORITES = 'No favorites yet.';
const NONE_OPEN = 'None of your favorites can be opened right now.';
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

it('lists favourites of any space as they are now, and says how to add one with none', async () => {
  seed(HOME, treeOf('Home', { Bread: BREAD }, { Recipes: RECIPES }));
  seed(WORK, treeOf('Work', { Plan: PLAN }));
  const router = await mount();
  await expect.poll(text).toContain(NO_FAVORITES);
  await star(page(PLAN, WORK));
  await star({ kind: 'folder', id: RECIPES, spaceId: HOME });
  await expect.poll(rows).toEqual(['PlanWork', '⭐RecipesHome']);
  expect(text()).not.toContain(NO_FAVORITES);
  // Renamed, by anyone.
  seed(WORK, treeOf('Work', { 'Plan B': PLAN }));
  await expect.poll(rows).toEqual(['Plan BWork', '⭐RecipesHome']);
  document.querySelector<HTMLElement>('li:nth-child(2) a')!.click();
  await expect.poll(() => router.state.location.pathname).toBe(`/s/${HOME}/f/${RECIPES}`);
});

it('lists every recent page, newest first, until they are cleared', async () => {
  const pages = Object.fromEntries(
    Array.from({ length: 7 }, (_, i) => [`Page ${i}`, newId(PageId)]),
  );
  seed(HOME, treeOf('Home', pages));
  await mount('recent');
  await expect.poll(text).toContain('The pages you open show here.');
  expect(() => button('Clear recent pages')).toThrow();
  for (const id of Object.values(pages))
    await recentPages(ctx).opened({ spaceId: HOME, pageId: id });
  await expect.poll(rows).toEqual([6, 5, 4, 3, 2, 1, 0].map((i) => `Page ${i}Home`));
  await choose('Page 6', 'Add to favorites');
  expect(accountSettings(ctx).get().favourites).toEqual([page(pages['Page 6']!, HOME)]);
  button('Clear recent pages').click();
  await expect.poll(rows).toEqual([]);
  await expect.poll(text).toContain('The pages you open show here.');
});

it('says recent is empty only once what this device kept was read', async () => {
  const ready = vi.spyOn(recentPages(ctx), 'ready', 'get').mockReturnValue(false);
  await mount('recent');
  await expect.poll(text).toContain('on this device.');
  expect(text()).not.toContain('The pages you open show here.');
  ready.mockRestore();
  await recentPages(ctx).heard();
  cleanup();
  await mount('recent');
  await expect.poll(text).toContain('The pages you open show here.');
});

it('moves a favourite from the keyboard, keeps the focus on its row, and says where it is', async () => {
  seed(HOME, treeOf('Home', { Bread: BREAD, Notes: NOTES }));
  seed(WORK, treeOf('Work', {}));
  const gone = newId(PageId);
  for (const id of [BREAD, gone, NOTES]) await star(page(id, id === gone ? WORK : HOME));
  await mount();
  await expect.poll(rows).toEqual(['BreadHome', 'NotesHome']);
  await choose('Notes', 'Move up');
  await expect.poll(rows).toEqual(['NotesHome', 'BreadHome']);
  // The one not shown keeps its place after Bread.
  expect(
    accountSettings(ctx)
      .get()
      .favourites.map(({ id }) => id),
  ).toEqual([NOTES, BREAD, gone]);
  expect(document.querySelector('[role="status"]')?.textContent).toBe(
    'Notes is now 1 of 2 in Favorites.',
  );
  await expect
    .poll(() => document.activeElement?.getAttribute('aria-label'))
    .toBe('Actions for Notes');
  await choose('Notes', 'Move down');
  await expect.poll(rows).toEqual(['BreadHome', 'NotesHome']);
  await choose('Notes', 'Remove from favorites');
  await expect.poll(rows).toEqual(['BreadHome']);
});

it('moves a favourite by dragging it', async () => {
  seed(HOME, treeOf('Home', { Bread: BREAD, Notes: NOTES, Plan: PLAN }));
  for (const id of [BREAD, NOTES, PLAN]) await star(page(id, HOME));
  await mount();
  await expect.poll(rows).toEqual(['BreadHome', 'NotesHome', 'PlanHome']);
  const items = [...document.querySelectorAll('li')];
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
  await expect.poll(rows).toEqual(['NotesHome', 'PlanHome', 'BreadHome']);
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
  await expect.poll(rows).toEqual(['BreadWork']);
  expect(accountSettings(ctx).get().favourites).toEqual([
    page(there, WORK),
    page(deleted, HOME),
    unloaded,
  ]);
  // Its tree gave no answer, which says nothing of where it is.
  expect(asked.toSorted()).toEqual([BREAD, deleted].toSorted());
  cleanup();
  await mount('recent');
  await expect.poll(rows).toEqual(['BreadWork']);
});

it('shows nothing of a space the person lost, whatever its tree had before', async () => {
  seed(WORK, treeOf('Work', { Plan: PLAN }));
  await star(page(PLAN, WORK));
  await mount();
  await expect.poll(rows).toEqual(['PlanWork']);
  await queryClient
    .fetchQuery({
      queryKey: treeQuery(ctx, WORK).queryKey,
      queryFn: () => Promise.reject(new ApiError(404, 'not-found', 'Not found')),
      staleTime: 0,
    })
    .catch(() => {});
  await expect.poll(rows).toEqual([]);
  expect(accountSettings(ctx).get().favourites).toHaveLength(1);
});

it('reads another space’s tree again back online, and back in view, however fresh what it has is', async () => {
  // Read just now from what the device keeps, without the page.
  seed(WORK, treeOf('Work', {}));
  await star(page(PLAN, WORK));
  await mount();
  await expect.poll(() => asked).toEqual([PLAN]);
  const read = () => trees.filter((id) => id === WORK).length;
  expect(read()).toBe(0);
  onlineManager.setOnline(false);
  onlineManager.setOnline(true);
  await expect.poll(read).toBe(1);
  focusManager.setFocused(false);
  focusManager.setFocused(true);
  await expect.poll(read).toBe(2);
  focusManager.setFocused(undefined);
});

it('says so once none can be opened, and holds no place for a space that failed before', async () => {
  seed(HOME, treeOf('Home', {}));
  await star(page(BREAD, HOME));
  await mount();
  await expect.poll(text).toContain(NONE_OPEN);
  // Never loaded: its first read fails, and so does each after it.
  await star(page(PLAN, WORK));
  await expect.poll(() => trees.length).toBe(1);
  await expect.poll(text).toContain(NONE_OPEN);
  let held = false;
  const watch = new MutationObserver(() => (held ||= document.querySelector('li') !== null));
  watch.observe(document.body, { childList: true, subtree: true });
  await queryClient.refetchQueries({ queryKey: treeQuery(ctx, WORK).queryKey }).catch(() => {});
  await expect.poll(() => trees.length).toBeGreaterThan(1);
  expect(held).toBe(false);
  watch.disconnect();
});
