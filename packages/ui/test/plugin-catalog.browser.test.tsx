import type { ClientContext, PluginApproval } from '@wikistow/client';
import { libraryInstall, type pluginRoutes } from '@wikistow/contracts';
import { definePlugin } from '@wikistow/plugin-sdk';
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
import { page, userEvent } from 'vite-plus/test/browser/context';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vite-plus/test';
import { aiStatusQuery } from '../src/ai/session.ts';
import { i18n } from '../src/i18n/index.ts';
import { meQuery } from '../src/api.ts';
import { AppPluginsContext, type AppPlugins } from '../src/plugins/app-plugins.ts';
import {
  catalogEntries,
  daysAgo,
  shownEntries,
  type CatalogView,
} from '../src/plugins/catalog-model.ts';
import { CatalogSection } from '../src/plugins/catalog-section.tsx';
import { installedOf, standingOf } from '../src/plugins/installed.ts';
import { catalogQuery, libraryQuery } from '../src/plugins/library.ts';
import { createLocation } from '../src/plugins/location.ts';
import { createRuntime, PluginsContext } from '../src/plugins/runtime.ts';
import { memoryStore, type LibraryRequest } from '../src/plugins/store.ts';
import { OneOpen } from '../src/settings/rows.tsx';
import '../src/styles/app.css';
import { openVault } from './page-view.ts';
import { fakeScript, noPages, shownHandle, testSession } from './plugin-runtime.ts';

// Settings' Catalog section (#794): the public plugin catalog's plugins as
// a grid of small cards, with a hundred and more of them, and the dialog
// that describes one, whose Kind and From keep their longer text behind an
// info button.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

beforeAll(() => page.viewport(1280, 900));
afterAll(() => page.viewport(414, 896));

const unmounts: (() => void)[] = [];
afterEach(() => {
  for (const unmount of unmounts.splice(0)) unmount();
  vi.restoreAllMocks();
});

// The stand-in vault can't be locked again once open: the locked test goes
// first, and the rest share the one unlock.
const ctx = {
  contacts: { book: { payloads: { private: { extensions: {} } } } },
  trust: { byOwnOnly: false },
} as unknown as ClientContext;
let opened = false;

const DAY = 24 * 60 * 60_000;
const hashOf = (n: number) => n.toString(16).padStart(64, '0');

type Kind = 'theme' | 'script' | 'app';
type Made = {
  id: string;
  name?: string;
  kind?: Kind;
  description?: string;
  /** Days since this server received its newest version. */
  days?: number;
  author?: { login: string | null; name: string } | null;
  platforms?: pluginRoutes.LibraryVersion['manifest']['platforms'];
  files?: string[];
  /** How many versions it has, newest first. */
  versions?: number;
  hash?: string;
};

let made = 0;
const version = (plugin: Made, older = 0): pluginRoutes.LibraryVersion => ({
  hash: older === 0 && plugin.hash ? plugin.hash : hashOf(++made),
  manifest: {
    id: plugin.id,
    name: plugin.name ?? plugin.id,
    version: `1.${(plugin.versions ?? 1) - 1 - older}.0`,
    api: 1,
    description: plugin.description ?? `What ${plugin.id} does.`,
    styles: [],
    themes: [],
    access: plugin.kind === 'theme' ? 'none' : 'write',
    blocks: [],
    ...(plugin.kind === 'app' && { ui: 'ui.js' }),
    ...(plugin.kind === 'script' && { script: 'script.js' }),
    ...(plugin.platforms && { platforms: plugin.platforms }),
  } as pluginRoutes.LibraryVersion['manifest'],
  files: plugin.files ?? ['wikistow-plugin.json'],
  size: 40_000,
  uploadedAt: new Date(Date.now() - ((plugin.days ?? 0) + older * 40) * DAY).toISOString(),
});

const inLibrary = (plugin: Made, mine = false): pluginRoutes.LibraryPlugin => ({
  id: plugin.id,
  owner: { name: 'Ada Lovelace' },
  mine,
  versions: Array.from({ length: plugin.versions ?? 1 }, (_, older) => version(plugin, older)),
});

const listed = (
  plugins: Made[],
  library: pluginRoutes.LibraryPlugin[],
  more: Partial<pluginRoutes.CatalogInfo> = {},
): pluginRoutes.CatalogInfo => ({
  following: true,
  fetchedAt: new Date().toISOString(),
  plugins: plugins.map((plugin) => ({
    id: plugin.id,
    author: plugin.author === undefined ? { login: 'junovale', name: 'Juno Vale' } : plugin.author,
    repo: plugin.author === null ? null : `junovale/${plugin.id}`,
    versions: (library.find((each) => each.id === plugin.id)?.versions ?? []).map((each) => ({
      hash: each.hash,
      signedBy: { login: 'junovale', name: 'Juno Vale' },
    })),
  })),
  pulled: [],
  conflicts: [],
  ...more,
});

const KINDS: Kind[] = ['theme', 'script', 'app'];

/**
 * 120 catalog plugins: 40 of each kind, every fourth for the desktop app
 * only, each received on a day of its own, in an order that is neither the
 * library's (by ID) nor their names'.
 */
const HUNDRED: Made[] = Array.from({ length: 120 }, (_, n) => ({
  id: `plugin-${String(n).padStart(3, '0')}`,
  name: `Plugin ${String(119 - n).padStart(3, '0')}`,
  kind: KINDS[n % 3]!,
  description: n === 7 ? 'Counts the words on a page.' : `What plugin ${n} does.`,
  days: (n * 37) % 120,
  author:
    n % 10 === 0 ? { login: 'hollis', name: 'Hollis Aren' } : { login: 'junovale', name: 'Juno' },
  platforms:
    n % 4 === 0
      ? { desktop: 'full', browser: 'none', phone: 'none' }
      : { desktop: 'full', browser: 'full', phone: 'full' },
}));

type Drawn = Awaited<ReturnType<typeof draw>>;

/**
 * Draw the Catalog section at `/settings/catalog`, with `catalog` plugins
 * and `server` ones in the library.
 */
async function draw({
  catalog = [],
  server = [],
  info,
  approvals: approved = () => [],
  admin = false,
  ai = false,
  unlock = true,
}: {
  catalog?: Made[];
  server?: Made[];
  /** What the server says of the catalog, 'unknown' where it can't, or 'never' where no answer comes. */
  info?: Partial<pluginRoutes.CatalogInfo> | 'unknown' | 'never';
  approvals?: (library: pluginRoutes.LibraryPlugin[]) => { id: string; hash: string }[];
  admin?: boolean;
  ai?: boolean;
  unlock?: boolean;
} = {}) {
  if (unlock && !opened) {
    openVault(ctx);
    opened = true;
  }
  let library = [
    ...catalog.map((plugin) => inLibrary(plugin)),
    ...server.map((plugin) => inLibrary(plugin)),
  ];
  let details = listed(catalog, library, typeof info === 'object' ? info : {});
  const calls: string[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input.toString(), location.href);
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    calls.push(`${method} ${url.pathname}`);
    if (url.pathname === '/api/plugins/catalog') {
      if (info === 'never') return new Promise<Response>(() => {});
      return info === 'unknown'
        ? Response.json({ error: 'internal' }, { status: 500 })
        : Response.json(details);
    }
    if (url.pathname === '/api/plugins') return Response.json({ plugins: library });
    if (url.pathname.endsWith('/readme'))
      return Response.json({
        // With an address that has nowhere to break, as read mes often hold.
        readme: `# How to use it\n\nDrag **cards**.\n\nhttps://example.com/${'b'.repeat(150)}`,
        cut: false,
      });
    if (method === 'DELETE') {
      const id = url.pathname.split('/')[3];
      library = library.filter((plugin) => plugin.id !== id);
      details = { ...details, plugins: details.plugins.filter((plugin) => plugin.id !== id) };
      return new Response(null, { status: 204 });
    }
    return Response.json({});
  });

  const installs = memoryStore();
  const runtime = createRuntime(installs, {
    session: testSession(),
    pages: () => noPages,
    handle: (_caller, shown) => shownHandle(shown),
    changed: () => {},
    location: createLocation(),
    spaces: async () => [],
    renderMarkdown: () => () => {},
    code: {
      app: async () => ({ default: definePlugin({ activate: () => {} }) }),
      script: () => fakeScript([]).launch,
    },
  });
  runtime.start();
  let approvals = approved(library).map(
    (approval): PluginApproval =>
      ({ ...approval, enabled: true, access: [], settings: {}, ownParts: [] }) as PluginApproval,
  );
  const approving: LibraryRequest[] = [];
  const store = {
    approvals: () => approvals,
    // As the library store does: the hash approved replaces the one before, and it runs.
    approve: async (request: LibraryRequest) => {
      approving.push(request);
      approvals = [
        ...approvals.filter((each) => each.id !== request.id),
        {
          id: request.id,
          hash: request.hash,
          enabled: true,
          access: [],
          settings: {},
          ownParts: [],
        } as PluginApproval,
      ];
      await installs.approve(libraryInstall(request.manifest, request.hash, true));
    },
    folders: null,
    development: null,
  };
  await runtime.refresh();

  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, retry: false } },
  });
  client.setQueryData(libraryQuery(ctx).queryKey, library);
  if (info !== 'unknown' && info !== 'never') client.setQueryData(catalogQuery.queryKey, details);
  client.setQueryData(meQuery.queryKey, {
    account: { role: admin ? 'admin' : 'member' },
  } as never);
  client.setQueryData(aiStatusQuery.queryKey, { enabled: ai } as never);

  const root = createRootRoute({ component: Outlet });
  const settings = createRoute({
    getParentRoute: () => root,
    path: '/settings',
    component: () => (
      <OneOpen>
        <Outlet />
      </OneOpen>
    ),
  });
  const at = (path: string, component: () => React.ReactNode) =>
    createRoute({ getParentRoute: () => settings, path, component });
  const router = createRouter({
    routeTree: root.addChildren([
      settings.addChildren([
        at('/catalog', () => <CatalogSection />),
        at('/installed', () => <p>The Installed section</p>),
        at('/vault', () => <p>Vault and keys</p>),
        at('/installed/$pluginId', () => <p>One plugin’s page</p>),
      ]),
      createRoute({ getParentRoute: () => root, path: '/workshop', component: () => null }),
    ]),
    history: createMemoryHistory({ initialEntries: ['/settings/catalog'] }),
  });
  const container = document.createElement('div');
  document.body.prepend(container);
  const react = createRoot(container);
  await act(async () =>
    react.render(
      <QueryClientProvider client={client}>
        <AppPluginsContext value={{ store, runtime } as unknown as AppPlugins}>
          <PluginsContext value={runtime}>
            <RouterProvider router={router} />
          </PluginsContext>
        </AppPluginsContext>
      </QueryClientProvider>,
    ),
  );
  unmounts.push(() => {
    act(() => react.unmount());
    container.remove();
  });
  await expect.poll(() => container.querySelector('h2')?.textContent).toBe('Catalog');
  return {
    container,
    runtime,
    router,
    calls,
    approving,
    library: () => library,
    /** From now on the server can't say what the catalog holds. */
    catalogFails: () => {
      info = 'unknown';
    },
  };
}

/** An element's text as it reads, each piece set off by a space. */
function said(element: Element | null | undefined) {
  if (!element) return '';
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const pieces: string[] = [];
  while (walker.nextNode()) pieces.push(walker.currentNode.textContent ?? '');
  return pieces
    .join(' ')
    .replace(/\s+/g, ' ')
    .replace(/ ([,.?…])/g, '$1')
    .trim();
}
const cards = (box: HTMLElement) => [
  ...box.querySelectorAll<HTMLButtonElement>('ul[aria-label="Catalog plugins"] > li > button'),
];
/** Each card's name, with its badge, as its button is named. */
const names = (box: HTMLElement) =>
  cards(box).map((card) => said(document.getElementById(card.getAttribute('aria-labelledby')!)));
const card = (box: HTMLElement, name: string) => {
  const found = cards(box)[names(box).indexOf(name)];
  if (!found) throw new Error(`No card named ${name}`);
  return found;
};
const count = (box: HTMLElement) => said(box.querySelector('[role=status]'));
const button = (box: ParentNode, name: string | RegExp) => {
  const found = [...box.querySelectorAll<HTMLElement>('button, a')].find((each) => {
    const label = each.getAttribute('aria-label') ?? said(each);
    return typeof name === 'string' ? label === name : name.test(label);
  });
  if (!found) throw new Error(`No button named ${String(name)}`);
  return found;
};
const kind = (box: HTMLElement, label: string) =>
  [...box.querySelectorAll<HTMLButtonElement>('[role=group][aria-label=Kind] button')].find(
    (each) => said(each).startsWith(label),
  )!;
/** The dialog that describes a plugin, once it is open. */
const about = (box: HTMLElement) =>
  [...box.querySelectorAll<HTMLDialogElement>('dialog[open]')].find(
    (dialog) => dialog.querySelector('dl') !== null,
  ) ?? null;
/** The dialog open over the others, such as the approval. */
const top = (box: HTMLElement) =>
  [...box.querySelectorAll<HTMLDialogElement>('dialog[open]')].at(-1)!;
const fact = (dialog: HTMLElement, name: string) =>
  [...dialog.querySelectorAll('dl > div')].find(
    (row) => row.querySelector('dt')?.textContent === name,
  ) as HTMLElement | undefined;
async function open(box: HTMLElement, name: string) {
  await act(async () => userEvent.click(card(box, name)));
  await expect.poll(() => about(box)).not.toBeNull();
  return about(box)!;
}
const search = (box: HTMLElement) =>
  box.querySelector<HTMLInputElement>('input[aria-label="Search the catalog"]')!;
async function type(box: HTMLElement, text: string) {
  await act(async () => userEvent.fill(search(box), text));
}

it('says how long ago by the calendar’s days', () => {
  const now = new Date(2026, 10, 29, 9).getTime();
  const ago = (days: number, hour = 9) =>
    daysAgo(i18n.getFixedT('en', 'plugins'), new Date(2026, 10, 29 - days, hour).getTime(), now);
  expect(ago(0, 1)).toBe('today');
  // Ahead of this device's clock.
  expect(ago(-2)).toBe('today');
  expect(ago(1, 23)).toBe('yesterday');
  expect(ago(5)).toBe('5 days ago');
  expect(ago(13)).toBe('13 days ago');
  expect(ago(14)).toBe('2 weeks ago');
  expect(ago(59)).toBe('8 weeks ago');
  expect(ago(60)).toBe('2 months ago');
  expect(ago(364)).toBe('12 months ago');
  expect(ago(365)).toBe('1 year ago');
  expect(ago(800)).toBe('2 years ago');
});

it('filters, counts and sorts a hundred and more plugins', () => {
  const library = [
    ...HUNDRED.map((plugin) => inLibrary(plugin)),
    inLibrary({ id: 'our-own', kind: 'app' }),
  ];
  const entries = catalogEntries(library, listed(HUNDRED, library));
  // Nothing people on this server uploaded.
  expect(entries).toHaveLength(120);
  expect(entries.some((entry) => entry.plugin.id === 'our-own')).toBe(false);
  const view: CatalogView = { query: '', kind: 'all', here: false, sort: 'updated' };
  const show = (
    change: Partial<CatalogView>,
    device: 'browser' | 'desktop' | 'phone' = 'browser',
  ) => shownEntries(entries, { ...view, ...change }, device);

  const all = show({});
  expect(all.counts).toEqual({ all: 120, theme: 40, script: 40, app: 40 });
  // Recently updated: the newest first.
  expect(all.shown.slice(0, 3).map((entry) => entry.plugin.id)).toEqual([
    'plugin-000',
    'plugin-013',
    'plugin-026',
  ]);
  expect(
    show({ sort: 'name' })
      .shown.slice(0, 3)
      .map((entry) => entry.newest.manifest.name),
  ).toEqual(['Plugin 000', 'Plugin 001', 'Plugin 002']);
  expect(show({ sort: 'name' }).shown[0]?.plugin.id).toBe('plugin-119');

  for (const each of ['theme', 'script', 'app'] as const) {
    const narrowed = show({ kind: each });
    expect(narrowed.shown).toHaveLength(40);
    expect(narrowed.shown.every((entry) => entry.kind === each)).toBe(true);
    // The counts say what choosing each kind shows, whichever is chosen.
    expect(narrowed.counts).toEqual(all.counts);
  }

  // By name, by author (name or login) and by description, every word of it.
  expect(show({ query: 'plugin 042' }).shown.map((entry) => entry.plugin.id)).toEqual([
    'plugin-077',
  ]);
  expect(show({ query: 'HOLLIS' }).shown).toHaveLength(12);
  // The login as the dialog's From shows it.
  expect(show({ query: '@hollis' }).shown).toHaveLength(12);
  expect(show({ query: 'hollis' }).counts).toEqual({ all: 12, theme: 4, script: 4, app: 4 });
  expect(show({ query: ' words  counts ' }).shown.map((entry) => entry.plugin.id)).toEqual([
    'plugin-007',
  ]);
  expect(show({ query: 'nothing like it' }).shown).toEqual([]);

  // Every fourth says it works in the desktop app only.
  const here = show({ here: true });
  expect(here.shown).toHaveLength(90);
  expect(here.counts).toEqual({ all: 90, theme: 30, script: 30, app: 30 });
  expect(show({ here: true }, 'desktop').shown).toHaveLength(120);
  expect(show({ here: true, kind: 'theme', query: 'hollis' }).shown).toHaveLength(2);
  expect(show({ here: true, kind: 'theme', query: 'hollis' }, 'desktop').shown).toHaveLength(4);
});

it('asks for the vault before it lists anything', async () => {
  const { container } = await draw({ catalog: HUNDRED, unlock: false });
  expect(said(container)).toContain('Unlock your vault to see the catalog.');
  expect(cards(container)).toEqual([]);
});

it('lists none while the contacts kept here are out of date, then all once confirmed (#1560)', async () => {
  Object.assign(ctx.trust, { byOwnOnly: true });
  try {
    const { container, runtime } = await draw({ catalog: [{ id: 'tally' }] });
    expect(said(container)).toContain('Plugins from the library wait');
    expect(cards(container)).toEqual([]);
    // Confirmed: the runtime lists the plugins again, and the section draws with it.
    Object.assign(ctx.trust, { byOwnOnly: false });
    await act(() => runtime.refresh());
    expect(cards(container)).toHaveLength(1);
    expect(said(container)).not.toContain('Plugins from the library wait');
  } finally {
    Object.assign(ctx.trust, { byOwnOnly: false });
  }
});

it('lists a hundred and more catalog plugins, and none that people here uploaded', async () => {
  const { container } = await draw({
    catalog: HUNDRED,
    server: [{ id: 'our-own', name: 'Our own', kind: 'app' }],
  });
  expect(cards(container)).toHaveLength(120);
  expect(count(container)).toBe('Showing 120 plugins');
  expect(names(container)).not.toContain('Our own');
  expect(said(kind(container, 'All'))).toBe('All, 120');
  expect(said(kind(container, 'Themes'))).toBe('Themes, 40');
  expect(kind(container, 'All').getAttribute('aria-pressed')).toBe('true');
  // Recently updated first.
  expect(names(container).slice(0, 2)).toEqual(['Plugin 119', 'Plugin 106']);
  // More than one column at a computer's width: the second card beside the first.
  const [first, second] = cards(container).map((each) => each.getBoundingClientRect());
  expect(second!.left).toBeGreaterThan(first!.left);
  expect(second!.top).toBe(first!.top);

  await type(container, 'hollis');
  await expect.poll(() => count(container)).toBe('Showing 12 plugins');
  expect(cards(container)).toHaveLength(12);
  expect(said(kind(container, 'Scripts'))).toBe('Scripts, 4');

  await act(async () => userEvent.click(kind(container, 'Scripts')));
  expect(count(container)).toBe('Showing 4 plugins');
  expect(kind(container, 'Scripts').getAttribute('aria-pressed')).toBe('true');
  expect(cards(container).every((each) => said(each).includes('Script'))).toBe(true);

  await type(container, '');
  await expect.poll(() => count(container)).toBe('Showing 40 plugins');
  const here = container.querySelector<HTMLElement>('[role=switch]')!;
  expect(said(here.closest('label'))).toBe('Works on this browser');
  await act(async () => userEvent.click(here));
  expect(count(container)).toBe('Showing 30 plugins');
  expect(said(kind(container, 'All'))).toBe('All, 90');

  await act(async () => userEvent.click(kind(container, 'All')));
  await act(async () => userEvent.click(button(container, 'Sort: Recently updated')));
  await act(async () =>
    userEvent.click(document.querySelector('[role=menuitemradio]:nth-child(2)')!),
  );
  expect(button(container, 'Sort: Name')).toBeTruthy();
  expect(names(container).slice(0, 3)).toEqual(['Plugin 000', 'Plugin 001', 'Plugin 002']);
  expect(count(container)).toBe('Showing 90 plugins');

  await type(container, 'no such plugin');
  await expect
    .poll(() => said(container))
    .toContain('No plugin in the catalog that matches says it works on this browser.');
  expect(count(container)).toBe('Showing 0 plugins');
});

it('draws a card as its name, who it is by, when it was updated, what it does and its kind', async () => {
  const { container } = await draw({
    catalog: [
      {
        id: 'kanban-boards',
        name: 'Kanban boards',
        kind: 'app',
        description: 'Boards kept as plain Markdown lists.',
        days: 5,
        author: { login: 'junovale', name: 'Juno Vale' },
      },
      { id: 'note-refactor', name: 'Note refactor', kind: 'script', days: 7, hash: 'a'.repeat(64) },
      { id: 'vault-tables', name: 'Vault tables', kind: 'app', days: 3, versions: 2 },
      { id: 'timeline', name: 'Timeline', kind: 'app', days: 9 },
      {
        id: 'folder-sync',
        name: 'Folder sync',
        kind: 'app',
        days: 4,
        platforms: { desktop: 'full', browser: 'none', phone: 'none' },
      },
      { id: 'old-theme', name: 'Old theme', kind: 'theme', days: 400, author: null },
    ],
    approvals: (library) => [
      { id: 'note-refactor', hash: 'a'.repeat(64) },
      // An older version than the newest: an update waits.
      {
        id: 'vault-tables',
        hash: library.find((each) => each.id === 'vault-tables')!.versions[1]!.hash,
      },
      // A version the library no longer has: it doesn't load.
      { id: 'timeline', hash: 'f'.repeat(64) },
    ],
  });
  expect(names(container)).toEqual([
    'Vault tables, Update',
    'Folder sync',
    'Kanban boards',
    'Note refactor, Installed',
    'Timeline, Needs attention',
    'Old theme',
  ]);
  const kanban = card(container, 'Kanban boards');
  expect(kanban.getAttribute('aria-haspopup')).toBe('dialog');
  const rest = document.getElementById(kanban.getAttribute('aria-describedby')!)!;
  expect(said(rest)).toBe(
    'By Juno Vale Updated 5 days ago Boards kept as plain Markdown lists. App',
  );
  expect(rest.querySelector('time')?.getAttribute('datetime')).toMatch(/^\d{4}-\d\d-\d\dT/);
  // Where it says it doesn't work here, the label says which devices it is for.
  expect(said(card(container, 'Folder sync'))).toContain('App · Desktop app only');
  // An author the server doesn't know: no By line.
  const unknown = said(card(container, 'Old theme'));
  expect(unknown).not.toContain('By ');
  expect(unknown).toContain('Updated 1 year ago');
  expect(unknown).toContain('Theme');
});

it('describes a plugin in a dialog, with Kind and From behind info buttons', async () => {
  const { container, calls } = await draw({
    catalog: [
      {
        id: 'kanban-boards',
        name: 'Kanban boards',
        kind: 'app',
        description: 'Boards kept as plain Markdown lists.',
        days: 5,
        author: { login: 'junovale', name: 'Juno Vale' },
        files: ['wikistow-plugin.json', 'README.md'],
        versions: 3,
      },
    ],
  });
  const opener = card(container, 'Kanban boards');
  // Its read me is fetched as the dialog opens, not before.
  expect(calls.filter((call) => call.endsWith('/readme'))).toEqual([]);
  const dialog = await open(container, 'Kanban boards');
  expect(calls.filter((call) => call.endsWith('/readme'))).toHaveLength(1);
  expect(said(dialog.querySelector('h2'))).toBe('Kanban boards');
  expect(dialog.getAttribute('aria-labelledby')).toBe(dialog.querySelector('h2')?.id);
  expect(said(document.getElementById(dialog.getAttribute('aria-describedby')!))).toBe(
    'By Juno Vale · Updated 5 days ago · Version 1.2.0',
  );
  expect(said(dialog)).toContain('Boards kept as plain Markdown lists.');

  // Kind shows only its badge, and From only the author's login.
  const kindRow = fact(dialog, 'Kind')!;
  const fromRow = fact(dialog, 'From')!;
  expect(said(kindRow.querySelector('dd'))).toBe('App');
  expect(said(fromRow.querySelector('dd'))).toBe('@junovale');
  expect(said(fact(dialog, 'Asks for')?.querySelector('dd'))).toBe(
    'Reading and changing drafts in the pages you choose.',
  );
  expect(said(fact(dialog, 'Works on')?.querySelector('dd'))).toBe('Devices not stated');
  expect(said(dialog)).not.toContain('WikiStow’s own trust');
  expect(said(dialog)).not.toContain('public plugin catalog');

  // With a mouse: the info button shows the trust text under the row, and hides it again.
  const aboutKind = button(kindRow, 'About this kind');
  expect(aboutKind.getAttribute('aria-expanded')).toBe('false');
  const kindText = document.getElementById(aboutKind.getAttribute('aria-controls')!)!;
  // There before its text is, and said as the text shows.
  expect(kindText.getAttribute('aria-live')).toBe('polite');
  expect(kindRow.contains(kindText)).toBe(true);
  expect(said(kindText)).toBe('');
  await act(async () => userEvent.click(aboutKind));
  expect(aboutKind.getAttribute('aria-expanded')).toBe('true');
  expect(said(kindText)).toContain('Its code runs inside WikiStow with WikiStow’s own trust');
  await act(async () => userEvent.click(aboutKind));
  expect(aboutKind.getAttribute('aria-expanded')).toBe('false');
  expect(said(kindText)).toBe('');

  // With the keyboard: Enter and Space on the button do the same.
  const aboutFrom = button(fromRow, 'About where it’s from');
  const fromText = document.getElementById(aboutFrom.getAttribute('aria-controls')!)!;
  aboutFrom.focus();
  await act(async () => userEvent.keyboard('{Enter}'));
  expect(aboutFrom.getAttribute('aria-expanded')).toBe('true');
  expect(said(fromText)).toBe(
    'From the public plugin catalog, by Juno Vale (@junovale). Juno Vale (@junovale) signed this version, and this server checked its files against that signature before adding it. Its source, junovale/kanban-boards',
  );
  expect(fromText.querySelector('a')?.getAttribute('href')).toBe(
    'https://github.com/junovale/kanban-boards',
  );
  await act(async () => userEvent.keyboard(' '));
  expect(aboutFrom.getAttribute('aria-expanded')).toBe('false');
  expect(said(fromText)).toBe('');

  // Its read me shows as the dialog opens, and its versions once asked for.
  await expect.poll(() => said(dialog.querySelector('section h1'))).toBe('How to use it');
  expect(said(dialog.querySelector('section h3'))).toBe('Read me');
  const versions = dialog.querySelector('details')!;
  expect(said(versions.querySelector('summary'))).toBe('3 versions');
  expect(versions.open).toBe(false);
  expect(versions.querySelectorAll('li')).toHaveLength(3);
  expect(said(versions.querySelector('li'))).toMatch(/^1\.2\.0, .+, 40 KB [0-9a-f]{64}$/);

  // Closing it gives the focus back to its card: by Escape, and by its Close button.
  await act(async () => userEvent.keyboard('{Escape}'));
  await expect.poll(() => about(container)).toBeNull();
  expect(document.activeElement).toBe(opener);
  // The card opens it by the keyboard too.
  opener.focus();
  await act(async () => userEvent.keyboard('{Enter}'));
  await expect.poll(() => about(container)).not.toBeNull();
  const again = about(container)!;
  await act(async () => userEvent.click(button(again, 'Close')));
  await expect.poll(() => about(container)).toBeNull();
  expect(document.activeElement).toBe(opener);
});

it('installs through the approval dialog, which shows the full trust text', async () => {
  const { container, approving } = await draw({
    catalog: [{ id: 'kanban-boards', name: 'Kanban boards', kind: 'app', days: 5 }],
  });
  const dialog = await open(container, 'Kanban boards');
  await act(async () => userEvent.click(button(dialog, 'Install…')));
  const approval = top(container);
  expect(approval).not.toBe(dialog);
  expect(said(approval.querySelector('h2'))).toBe('Install Kanban boards 1.0.0?');
  expect(said(approval)).toContain('Its code runs inside WikiStow with WikiStow’s own trust');
  expect(said(approval)).toContain(
    'Juno Vale (@junovale) signed this version, and this server checked its files against that signature before adding it.',
  );
  expect(approving).toEqual([]);
  await act(async () => userEvent.click(button(approval, 'Install')));
  await expect.poll(() => approving.map((request) => request.id)).toEqual(['kanban-boards']);
  // Installed: the dialog and the card say so, and Manage takes the focus Install… had.
  await expect
    .poll(() => said(dialog.querySelector('h2')?.parentElement))
    .toBe('Kanban boards Installed');
  expect(top(container)).toBe(dialog);
  const manage = button(dialog, 'Manage');
  await expect.poll(() => document.activeElement).toBe(manage);
  expect(names(container)).toEqual(['Kanban boards, Installed']);
});

it('offers an update, and says why what was installed doesn’t load', async () => {
  const { container, approving } = await draw({
    catalog: [
      { id: 'vault-tables', name: 'Vault tables', kind: 'script', versions: 2 },
      { id: 'timeline', name: 'Timeline', kind: 'theme' },
    ],
    approvals: (library) => [
      { id: 'vault-tables', hash: library[0]!.versions[1]!.hash },
      { id: 'timeline', hash: 'f'.repeat(64) },
    ],
    info: { pulled: [{ id: 'timeline', hash: 'f'.repeat(64), reason: 'It sent pages away.' }] },
  });
  let dialog = await open(container, 'Vault tables, Update');
  expect(said(dialog)).toContain('Version 1.1.0 is in the catalog. You have 1.0.0.');
  expect(said(dialog.querySelector('details'))).toContain('the one you installed');
  await act(async () => userEvent.click(button(dialog, 'Update…')));
  expect(said(top(container).querySelector('h2'))).toBe('Update Vault tables 1.1.0?');
  expect(said(top(container))).toContain('It replaces version 1.0.0.');
  await act(async () => userEvent.click(button(top(container), 'Update')));
  await expect.poll(() => approving).toHaveLength(1);
  await expect.poll(() => names(container)).toContain('Vault tables, Installed');
  await act(async () => userEvent.keyboard('{Escape}'));
  await expect.poll(() => about(container)).toBeNull();

  dialog = await open(container, 'Timeline, Needs attention');
  expect(said(dialog)).toContain(
    'The version you installed is no longer in the library, so it doesn’t load. Pages keep its blocks. The plugin catalog pulled it: It sent pages away.',
  );
  expect(button(dialog, 'Install 1.0.0…')).toBeTruthy();
  expect(button(dialog, 'Manage')).toBeTruthy();
});

it('calls a pulled version one that needs attention, even where a copy of it still runs', () => {
  // The desktop app keeps running its copy of 2.0.0 after the catalog pulled it
  // from the library, where 1.0.0 is the newest left: no plain update.
  const plugin = inLibrary({ id: 'two', kind: 'theme' });
  const kept = 'e'.repeat(64);
  const approvals = [{ id: 'two', hash: kept }] as PluginApproval[];
  const running = [
    {
      plugin: libraryInstall({ ...plugin.versions[0]!.manifest, version: '2.0.0' }, kept, true),
      problem: null,
    },
  ];
  const details = listed([{ id: 'two' }], [plugin]);
  const known = { running, approvals, unavailable: {} };
  const waiting = installedOf(plugin, { ...known, catalog: details });
  expect(waiting).toMatchObject({ plugin: { manifest: { version: '2.0.0' } }, pulled: null });
  expect(waiting && standingOf(waiting)).toBe('update');
  const pulled = { ...details, pulled: [{ id: 'two', hash: kept, reason: 'It broke pages.' }] };
  const gone = installedOf(plugin, { ...known, catalog: pulled });
  expect(gone).toMatchObject({
    plugin: { manifest: { version: '2.0.0' } },
    update: { hash: plugin.versions[0]!.hash },
    pulled: 'It broke pages.',
  });
  expect(gone && standingOf(gone)).toBe('attention');
  expect(installedOf(plugin, { ...known, approvals: [], catalog: pulled })).toBeNull();
  // A plugin may be named as something every object has: no problem of its own.
  const named = inLibrary({ id: 'constructor', kind: 'theme' });
  const own = [{ id: 'constructor', hash: named.versions[0]!.hash }] as PluginApproval[];
  const plain = installedOf(named, {
    running: [],
    approvals: own,
    unavailable: {},
    catalog: details,
  });
  expect(plain && standingOf(plain)).toBe('installed');
});

it('opens an installed plugin’s own page under Installed', async () => {
  const { container } = await draw({
    catalog: [
      { id: 'note-refactor', name: 'Note refactor', kind: 'script' as const, hash: 'a'.repeat(64) },
    ],
    approvals: () => [{ id: 'note-refactor', hash: 'a'.repeat(64) }],
  });
  const dialog = await open(container, 'Note refactor, Installed');
  expect(button(dialog, 'Manage').getAttribute('href')).toBe('/settings/installed/note-refactor');
  await act(async () => userEvent.click(button(dialog, 'Manage')));
  await expect.poll(() => said(container)).toContain('One plugin’s page');
});

it('keeps the search and the filters while Settings stays open', async () => {
  const { container, router } = await draw({ catalog: HUNDRED });
  await type(container, 'hollis');
  await act(async () => userEvent.click(kind(container, 'Apps')));
  await expect.poll(() => count(container)).toBe('Showing 4 plugins');
  await act(async () => router.navigate({ to: '/settings/vault' }));
  await expect.poll(() => said(container)).toContain('Vault and keys');
  await act(async () => router.navigate({ to: '/settings/catalog' }));
  await expect.poll(() => count(container)).toBe('Showing 4 plugins');
  expect(search(container).value).toBe('hollis');
  expect(kind(container, 'Apps').getAttribute('aria-pressed')).toBe('true');
});

it('says so where the server follows no catalog, has taken nothing yet, or can’t say', async () => {
  let drawn: Drawn = await draw({ info: { following: false }, server: [{ id: 'our-own' }] });
  expect(said(drawn.container)).toContain('This server doesn’t follow the public plugin catalog.');
  expect(cards(drawn.container)).toEqual([]);
  expect(search(drawn.container)).toBeNull();
  for (const unmount of unmounts.splice(0)) unmount();

  drawn = await draw({ server: [{ id: 'our-own' }] });
  expect(said(drawn.container)).toContain(
    'No plugins yet. Plugins from the public plugin catalog show here once this server has followed it.',
  );
  for (const unmount of unmounts.splice(0)) unmount();

  // No answer yet: nothing is listed, and nothing is called missing.
  drawn = await draw({ catalog: HUNDRED, info: 'never' });
  expect(said(drawn.container)).toContain('Asking this server for the catalog…');
  expect(cards(drawn.container)).toEqual([]);
  for (const unmount of unmounts.splice(0)) unmount();

  // It can't say which plugins are the catalog's: none is listed until it can.
  drawn = await draw({ catalog: HUNDRED, info: 'unknown' });
  await expect
    .poll(() => said(drawn.container))
    .toContain(
      'This server couldn’t say which plugins come from the public plugin catalog, so none is listed here.',
    );
  expect(cards(drawn.container)).toEqual([]);
  expect(button(drawn.container, 'Try again')).toBeTruthy();
  for (const unmount of unmounts.splice(0)) unmount();

  // It stopped following: what it took before stays, and says so.
  drawn = await draw({ catalog: HUNDRED.slice(0, 3), info: { following: false } });
  expect(cards(drawn.container)).toHaveLength(3);
  expect(said(drawn.container)).toContain(
    'This server has stopped following the public plugin catalog',
  );
});

it('tells an administrator of the catalog IDs this server’s own plugins keep', async () => {
  const conflicts = { conflicts: ['word-count', 'tasks'] };
  const member = await draw({ catalog: HUNDRED.slice(0, 2), info: conflicts });
  expect(said(member.container)).not.toContain('also lists');
  for (const unmount of unmounts.splice(0)) unmount();
  const admin = await draw({ catalog: HUNDRED.slice(0, 2), info: conflicts, admin: true });
  expect(said(admin.container)).toContain(
    'The public plugin catalog also lists word-count and tasks. This server’s own plugin of that ID was here first, so the catalog’s isn’t followed here.',
  );
});

it('reads From as Catalog where the server doesn’t know the author', async () => {
  const { container } = await draw({
    catalog: [{ id: 'old-theme', name: 'Old theme', kind: 'theme', author: null }],
  });
  const dialog = await open(container, 'Old theme');
  expect(said(document.getElementById(dialog.getAttribute('aria-describedby')!))).toBe(
    'Updated today · Version 1.0.0',
  );
  const from = fact(dialog, 'From')!;
  expect(said(from.querySelector('dd'))).toBe('Catalog');
  // A theme runs no code, and asks for no pages.
  expect(fact(dialog, 'Asks for')).toBeUndefined();
  await act(async () => userEvent.click(button(from, 'About where it’s from')));
  expect(said(from)).toContain(
    'From the public plugin catalog; this server doesn’t know its author.',
  );
  expect(said(from)).toContain('This server doesn’t know where its source is.');
});

it('warns where the plugin says it doesn’t work on the device in use', async () => {
  const { container } = await draw({
    catalog: [
      {
        id: 'folder-sync',
        name: 'Folder sync',
        kind: 'app',
        platforms: { desktop: 'full', browser: 'none', phone: 'none', note: 'Needs a folder.' },
      },
    ],
  });
  const dialog = await open(container, 'Folder sync');
  const works = fact(dialog, 'Works on')!;
  expect(said(works.querySelector('dd'))).toBe(
    'Desktop app only Needs a folder. It says it doesn’t work in a computer’s browser, which is what you’re using.',
  );
  expect(works.querySelector('[role=alert]')).not.toBeNull();
});

it('brings into view why a change at the dialog’s foot failed', async () => {
  await page.viewport(1280, 420);
  try {
    const { container, catalogFails } = await draw({
      admin: true,
      catalog: [
        {
          id: 'kanban-boards',
          name: 'Kanban boards',
          kind: 'app',
          description: 'Boards kept as plain Markdown lists. '.repeat(8),
          files: ['wikistow-plugin.json', 'README.md'],
          versions: 3,
        },
      ],
    });
    const dialog = await open(container, 'Kanban boards');
    await expect.poll(() => said(dialog.querySelector('section h1'))).toBe('How to use it');
    const body = dialog.firstElementChild!;
    // Taller than the window: its foot is a scroll away from its head.
    expect(body.scrollHeight).toBeGreaterThan(body.clientHeight);
    catalogFails();
    await act(async () => userEvent.click(button(dialog, 'Remove from this server')));
    await expect.poll(() => dialog.querySelector('[role=alert]')).not.toBeNull();
    const alert = dialog.querySelector('[role=alert]')!;
    expect(said(alert)).toContain('so nothing was removed. Try again.');
    const [shown, within] = [alert.getBoundingClientRect(), body.getBoundingClientRect()];
    expect(shown.top).toBeGreaterThanOrEqual(within.top);
    expect(shown.bottom).toBeLessThanOrEqual(within.bottom);
  } finally {
    await page.viewport(1280, 900);
  }
});

it('lets an administrator remove a catalog plugin from this server, after asking afresh', async () => {
  const one = { catalog: [{ id: 'kanban-boards', name: 'Kanban boards', kind: 'app' as const }] };
  const member = await draw(one);
  let dialog = await open(member.container, 'Kanban boards');
  expect(said(dialog)).not.toContain('Remove');
  for (const unmount of unmounts.splice(0)) unmount();

  const { container, calls, library } = await draw({ ...one, admin: true });
  const opener = card(container, 'Kanban boards');
  dialog = await open(container, 'Kanban boards');
  calls.length = 0;
  await act(async () => userEvent.click(button(dialog, 'Remove from this server')));
  await expect.poll(() => top(container)).not.toBe(dialog);
  // Whether it is the catalog's was asked afresh.
  expect(calls).toEqual(['GET /api/plugins/catalog']);
  const confirm = top(container);
  expect(said(confirm.querySelector('h2'))).toBe('Remove Kanban boards from this server?');
  expect(said(confirm)).toContain('this server won’t take it from the catalog again');
  // Cancelled, the button that asked has the focus again.
  await act(async () => userEvent.click(button(confirm, 'Cancel')));
  await expect.poll(() => top(container)).toBe(dialog);
  await expect.poll(() => document.activeElement).toBe(button(dialog, 'Remove from this server'));
  await act(async () => userEvent.click(button(dialog, 'Remove from this server')));
  await expect.poll(() => top(container)).not.toBe(dialog);
  await act(async () => userEvent.click(button(top(container), 'Remove')));
  await expect.poll(() => library()).toEqual([]);
  expect(calls).toContain('DELETE /api/plugins/kanban-boards');
  // Gone from the library: its dialog closes, and the section says what is left.
  await expect.poll(() => container.querySelector('dialog[open]')).toBeNull();
  expect(opener.isConnected).toBe(false);
  await expect.poll(() => said(container)).toContain('No plugins yet.');
});

it('offers Change with the assistant where the version carries its source', async () => {
  const withSource = {
    id: 'kanban-boards',
    name: 'Kanban boards',
    kind: 'app' as const,
    files: ['wikistow-plugin.json', 'source/wikistow-plugin.json'],
  };
  const off = await draw({ catalog: [withSource] });
  expect(said(await open(off.container, 'Kanban boards'))).not.toContain('assistant');
  for (const unmount of unmounts.splice(0)) unmount();
  const none = await draw({
    catalog: [{ ...withSource, files: ['wikistow-plugin.json'] }],
    ai: true,
  });
  expect(said(await open(none.container, 'Kanban boards'))).not.toContain('assistant');
  for (const unmount of unmounts.splice(0)) unmount();
  const on = await draw({ catalog: [withSource], ai: true });
  expect(
    button(await open(on.container, 'Kanban boards'), 'Change with the assistant'),
  ).toBeTruthy();
});

it('is one column at a phone’s width, with a dialog that fits', async () => {
  await page.viewport(390, 800);
  try {
    const { container } = await draw({
      // An administrator, told of an ID with nowhere to break.
      admin: true,
      info: { conflicts: ['w'.repeat(40)] },
      catalog: [
        ...HUNDRED.slice(0, 6),
        {
          id: 'long',
          name: 'A plugin with quite a long name that wraps',
          kind: 'app',
          // A long address and a long login, neither with anywhere to break.
          description: `https://example.com/${'a'.repeat(120)} ${'Words. '.repeat(40)}`,
          author: { login: 'x'.repeat(39), name: 'Someone' },
          files: ['wikistow-plugin.json', 'README.md'],
          versions: 3,
        },
      ],
    });
    const lefts = new Set(
      cards(container).map((each) => Math.round(each.getBoundingClientRect().left)),
    );
    expect(lefts.size).toBe(1);
    const [top, next] = cards(container).map((each) => each.getBoundingClientRect().top);
    expect(next).toBeGreaterThan(top!);
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
    // On a phone the switch asks about a phone.
    expect(said(container.querySelector('[role=switch]')?.closest('label'))).toBe(
      'Works on this phone',
    );
    // The description is cut off after four lines.
    const long = card(container, 'A plugin with quite a long name that wraps');
    const clamped = [...long.querySelectorAll('span')].find((span) =>
      span.textContent.startsWith('https://'),
    )!;
    expect(clamped.getBoundingClientRect().height).toBeLessThan(
      4.5 * parseFloat(getComputedStyle(clamped).lineHeight),
    );
    const dialog = await open(container, 'A plugin with quite a long name that wraps');
    const box = dialog.getBoundingClientRect();
    expect(box.left).toBeGreaterThanOrEqual(0);
    expect(box.right).toBeLessThanOrEqual(390);
    expect(box.top).toBeGreaterThanOrEqual(0);
    expect(box.bottom).toBeLessThanOrEqual(800);
    // Nothing in it is wider than it is, its read me's long address included.
    await expect.poll(() => said(dialog.querySelector('section h1'))).toBe('How to use it');
    const body = dialog.firstElementChild!;
    expect(body.scrollWidth).toBeLessThanOrEqual(body.clientWidth);
  } finally {
    await page.viewport(1280, 900);
  }
});
