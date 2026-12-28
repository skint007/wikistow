import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vite-plus/test';
import { availability, sendsFirst, type Waiting } from '../src/shell/availability.ts';
import { FolderMenu, folderActions, pageActions, type PageInfo } from '../src/shell/tree-menus.tsx';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.replaceChildren();
});

/** An editor's folder menu, open, with every action recorded as it runs. */
async function openMenu(waiting: Waiting, toSort = waiting) {
  const ran: string[] = [];
  const run = (name: string) => () => ran.push(name);
  const actions = folderActions({
    onOpen: run('open'),
    star: { label: 'Add to favourites', toggle: async () => void run('star')() },
    editing: {
      onNewPage: run('new page'),
      onNewFromTemplate: run('template'),
      onNewFolder: run('new folder'),
      onRename: run('rename'),
      onRestyle: run('restyle'),
      onSortByName: run('sort by name'),
      toSort,
      ordering: { onMoveUp: run('move up'), onMoveDown: run('move down') },
      onMove: run('move'),
      onCopy: run('copy'),
      onShare: run('share'),
      onDelete: run('delete'),
    },
    onExport: run('export'),
    onImport: run('import'),
  });
  const container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  act(() => root?.render(<FolderMenu name="Trips" actions={actions} waiting={waiting} />));
  const trigger = container.querySelector<HTMLButtonElement>('[aria-label="Actions for Trips"]');
  if (!trigger) throw new Error('No menu button');
  await act(async () => {
    trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
  });
  await vi.waitFor(() => expect(document.querySelector('[role="menu"]')).not.toBeNull());
  const item = (label: string) => {
    const found = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (element) => element.textContent === label,
    );
    if (!found) throw new Error(`No item ${label}`);
    return found;
  };
  return { ran, item, actions };
}

it('holds each item as its kind says, for a folder made offline', async () => {
  const { ran, item, actions } = await openMenu('made');
  for (const { label, kind } of actions) {
    const now = availability(kind, { offline: false, waiting: 'made' });
    expect(item(label).dataset['hint'], label).toBe(now.allowed ? undefined : now.hint);
  }
  // Waiting, it does nothing; one that runs offline still does.
  act(() => item('Share…').click());
  expect(ran).toEqual([]);
  act(() => item('New page here').click());
  expect(ran).toEqual(['new page']);
});

it('stars a folder whatever waits, as the star is the person’s own (#1733)', async () => {
  const { ran, item } = await openMenu('made');
  act(() => item('Add to favourites').click());
  expect(ran).toEqual(['star']);
});

it('holds Sort by name while a change to the folder, such as its order, waits (#1304)', async () => {
  const { ran, item } = await openMenu('changed');
  expect(item('Sort by name').dataset['hint']).toBe(sendsFirst());
  act(() => item('Sort by name').click());
  expect(ran).toEqual([]);
  // The next reorder adds to the one waiting.
  act(() => item('Move up').click());
  expect(ran).toEqual(['move up']);
});

it('offers every action online for a folder the server has', async () => {
  const { ran, item } = await openMenu('none');
  expect(item('Rename…').hasAttribute('aria-disabled')).toBe(false);
  act(() => item('Rename…').click());
  expect(ran).toEqual(['rename']);
});

it('offers Rename… for a page to editors who can publish it, as a rename publishes', () => {
  const info = (role: 'reader' | 'editor', canPublish: boolean, draftHead: string | null) =>
    ({
      role,
      canPublish,
      heads: { draftHead, publishedHead: 'p1', draftChanges: false },
    }) as unknown as PageInfo;
  const chosen: string[] = [];
  const labels = (page: PageInfo) =>
    pageActions(page, false, null, (action) => chosen.push(action)).map(({ label }) => label);
  const renames = pageActions(info('editor', true, 'd1'), false, null, (action) =>
    chosen.push(action),
  ).find(({ label }) => label === 'Rename…');
  expect(renames?.kind).toBe('rename-page');
  renames?.onSelect();
  expect(chosen).toEqual(['rename']);
  expect(labels(info('editor', false, 'd1'))).not.toContain('Rename…');
  expect(labels(info('reader', true, 'd1'))).not.toContain('Rename…');
  // A copy published from another page has no draft of its own to rename.
  expect(labels(info('editor', true, null))).not.toContain('Rename…');
});

it('holds Unpublish… for a page while a Publish of it waits (#1313)', () => {
  const info = {
    role: 'editor',
    canPublish: true,
    heads: { draftHead: 'd1', publishedHead: 'p1', draftChanges: true },
  } as unknown as PageInfo;
  const unpublish = pageActions(info, false, null, () => {}).find(
    ({ label }) => label === 'Unpublish…',
  );
  expect(unpublish?.kind).toBe('unpublish');
});

it('holds only Sort by name for a move waiting to go to a place in the folder (#1656)', async () => {
  const { ran, item } = await openMenu('none', 'changed');
  const sort = item('Sort by name');
  expect(sort.getAttribute('aria-disabled')).toBe('true');
  expect(sort.dataset.hint).toBe(sendsFirst());
  await act(async () => sort.click());
  expect(ran).toEqual([]);
  expect(item('Copy to…').getAttribute('aria-disabled')).not.toBe('true');
});
