import type { ClientContext } from '@wikistow/client';
import type { pluginRoutes } from '@wikistow/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useLocation,
} from '@tanstack/react-router';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { userEvent } from 'vite-plus/test/browser/context';
import { afterEach, expect, it, vi } from 'vite-plus/test';
import { catalogQuery, libraryQuery } from '../src/plugins/library.ts';
import { PluginsContext } from '../src/plugins/runtime.ts';
import {
  FormRow,
  OneOpen,
  SettingRow,
  SettingsCard,
  useKeptInSettings,
} from '../src/settings/rows.tsx';
import { sectionAt } from '../src/settings/sections.ts';
import { SettingsNav } from '../src/settings/settings-nav.tsx';
import '../src/styles/app.css';
import { openVault } from './page-view.ts';
import { testRuntime, type TestPlugin } from './plugin-runtime.ts';
import type { Unavailable } from '../src/plugins/store.ts';

// Settings' shell (#791): the sidebar marks the section shown and counts
// the plugins once it knows them, and a section's forms open one at a time,
// by the address's hash too.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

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
const unlock = () => {
  if (!opened) openVault(ctx);
  opened = true;
};

const manifest = (id: string) =>
  ({
    id,
    name: id,
    version: '1.0.0',
    api: 1,
    description: '',
    styles: [],
    themes: [],
    access: 'none',
    blocks: [],
  }) as pluginRoutes.LibraryVersion['manifest'];

const inLibrary = (id: string): pluginRoutes.LibraryPlugin => ({
  id,
  owner: { name: 'Ada Lovelace' },
  mine: false,
  versions: [
    {
      hash: 'a'.repeat(64),
      manifest: manifest(id),
      files: [],
      size: 10,
      uploadedAt: '2026-11-29T00:00:00.000Z',
    },
  ],
});

const catalogOf = (...ids: string[]): pluginRoutes.CatalogInfo => ({
  following: true,
  fetchedAt: '2026-11-29T00:00:00.000Z',
  plugins: ids.map((id) => ({ id, author: null, repo: null, versions: [] })),
  pulled: [],
  conflicts: [],
});

/** Draw `page` at `at`, under a router, a query client and a plugin runtime. */
async function draw(
  page: () => ReactNode,
  {
    at = '/settings/vault',
    plugins = [],
    unavailable,
    library,
    catalog,
  }: {
    at?: string;
    plugins?: TestPlugin[];
    /** What the runtime couldn't load, by ID, with why. */
    unavailable?: Record<string, Unavailable>;
    library?: pluginRoutes.LibraryPlugin[];
    catalog?: pluginRoutes.CatalogInfo;
  } = {},
) {
  const made = await testRuntime(plugins, unavailable ? { unavailable } : {});
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, retry: false } },
  });
  if (library) client.setQueryData(libraryQuery(ctx).queryKey, library);
  if (catalog) client.setQueryData(catalogQuery.queryKey, catalog);
  const root = createRootRoute({ component: Outlet });
  const settings = createRoute({
    getParentRoute: () => root,
    path: '/settings/$',
    component: page,
  });
  const router = createRouter({
    routeTree: root.addChildren([settings]),
    history: createMemoryHistory({ initialEntries: [at] }),
  });
  const container = document.createElement('div');
  document.body.prepend(container);
  const react = createRoot(container);
  await act(async () =>
    react.render(
      <QueryClientProvider client={client}>
        <PluginsContext value={made.runtime}>
          <RouterProvider router={router} />
        </PluginsContext>
      </QueryClientProvider>,
    ),
  );
  unmounts.push(() => {
    act(() => react.unmount());
    container.remove();
  });
  await expect.poll(() => container.firstElementChild).not.toBeNull();
  return { ...made, router, container };
}

const Nav = () => <SettingsNav current={sectionAt(location.pathname)} />;
const link = (box: HTMLElement, section: string) =>
  box.querySelector<HTMLAnchorElement>(`a[data-section="${section}"]`)!;
/** A link's text with its spaces tidied, as a screen reader would say it. */
const said = (element: HTMLElement) => element.textContent.replace(/\s+/g, ' ').trim();

it('shows no plugin counts while the vault is locked', async () => {
  const { container } = await draw(() => <SettingsNav current="vault" />, {
    plugins: [{ id: 'one' }],
    library: [inLibrary('one'), inLibrary('two')],
    catalog: catalogOf('one'),
  });
  expect(said(link(container, 'installed'))).toBe('Installed');
  expect(said(link(container, 'catalog'))).toBe('Catalog');
  expect(said(link(container, 'this-server'))).toBe('This server');
});

it('lists every section under its heading and marks the one shown', async () => {
  unlock();
  const { container } = await draw(() => <SettingsNav current="vault" />);
  const nav = container.querySelector('nav')!;
  expect(nav.getAttribute('aria-label')).toBe('Settings');
  const lists = [...nav.querySelectorAll('ul')].map((list) => ({
    name: document.getElementById(list.getAttribute('aria-labelledby')!)!.textContent,
    links: [...list.querySelectorAll('a')].map((each) => each.textContent),
  }));
  expect(lists).toEqual([
    { name: 'You', links: ['Account', 'Sign-in', 'Vault and keys'] },
    { name: 'This app', links: ['Appearance', 'Pages', 'Offline and search', 'AI assistant'] },
    { name: 'Plugins', links: ['Installed', 'Catalog', 'This server', 'Build and test'] },
  ]);
  expect(
    [...nav.querySelectorAll('[aria-current="page"]')].map((each) => each.textContent),
  ).toEqual(['Vault and keys']);
  expect(link(container, 'vault').getAttribute('href')).toBe('/settings/vault');
});

it('counts the plugins once it knows them, with a dot when one needs attention', async () => {
  unlock();
  const { container, runtime } = await draw(() => <SettingsNav current="installed" />, {
    // Installed from folders: a library plugin is counted by the account's approval of it.
    plugins: [
      { id: 'works', library: false },
      {
        id: 'breaks',
        library: false,
        activate: () => {
          throw new Error('It broke');
        },
      },
    ],
    library: [inLibrary('one'), inLibrary('two'), inLibrary('three')],
    catalog: catalogOf('one'),
  });
  await expect.poll(() => runtime.get().plugins.filter(({ problem }) => problem).length).toBe(1);
  await expect
    .poll(() => said(link(container, 'installed')))
    .toBe('Installed, 1 needs attention, 2');
  expect(link(container, 'installed').querySelector('[title="1 needs attention"]')).not.toBeNull();
  // The catalog's own, and what people on this server uploaded.
  expect(said(link(container, 'catalog'))).toBe('Catalog, 1');
  expect(said(link(container, 'this-server'))).toBe('This server, 2');
  expect(said(link(container, 'build-and-test'))).toBe('Build and test');
});

it('counts none while the contacts kept here are out of date (#1560)', async () => {
  unlock();
  const approved = { id: 'tally', hash: 'a'.repeat(64), enabled: true, access: [] };
  const extensions = ctx.contacts.book.payloads.private.extensions as Record<string, unknown>;
  extensions['wikistow.plugins'] = { plugins: [approved] };
  Object.assign(ctx.trust, { byOwnOnly: true });
  try {
    const { container } = await draw(() => <SettingsNav current="installed" />, {});
    await expect.poll(() => said(link(container, 'installed'))).toBe('Installed');
  } finally {
    Object.assign(ctx.trust, { byOwnOnly: false });
    delete extensions['wikistow.plugins'];
  }
});

it('puts the dot on a plugin the Installed list marks: one whose version the catalog pulled, though it still runs', async () => {
  unlock();
  // The account approved it, and its copy still runs here.
  const approved = { id: 'pulled', hash: 'a'.repeat(64), enabled: true, access: [] };
  const extensions = ctx.contacts.book.payloads.private.extensions as Record<string, unknown>;
  extensions['wikistow.plugins'] = { plugins: [approved] };
  try {
    const drawn = (catalog: pluginRoutes.CatalogInfo) =>
      draw(() => <SettingsNav current="installed" />, {
        plugins: [{ id: 'pulled', key: approved.hash }],
        library: [inLibrary('pulled')],
        catalog,
      });
    const fine = await drawn(catalogOf('pulled'));
    await expect.poll(() => said(link(fine.container, 'installed'))).toBe('Installed, 1');
    for (const unmount of unmounts.splice(0)) unmount();
    const { container } = await drawn({
      ...catalogOf('pulled'),
      pulled: [{ id: 'pulled', hash: approved.hash, reason: 'It lost drafts.' }],
    });
    await expect
      .poll(() => said(link(container, 'installed')))
      .toBe('Installed, 1 needs attention, 1');
  } finally {
    delete extensions['wikistow.plugins'];
  }
});

it('keeps the dot for a plugin the runtime couldn’t load, where the library doesn’t answer', async () => {
  unlock();
  // Approved, its copy missing, and the server away: nothing says what it is.
  const approved = { id: 'gone', hash: 'b'.repeat(64), enabled: true, access: [] };
  const extensions = ctx.contacts.book.payloads.private.extensions as Record<string, unknown>;
  extensions['wikistow.plugins'] = { plugins: [approved] };
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
    Response.json({ error: 'internal' }, { status: 500 }),
  );
  try {
    const { container } = await draw(() => <SettingsNav current="installed" />, {
      unavailable: { gone: 'not-downloaded' },
    });
    await expect
      .poll(() => said(link(container, 'installed')))
      .toBe('Installed, 1 needs attention, 1');
  } finally {
    delete extensions['wikistow.plugins'];
  }
});

it('counts nothing of the library until the server says which plugins are the catalog’s', async () => {
  unlock();
  // The catalog's answer never comes.
  vi.spyOn(globalThis, 'fetch').mockReturnValue(new Promise(() => {}));
  const { container } = await draw(() => <SettingsNav current="installed" />, {
    plugins: [{ id: 'works', library: false }],
    library: [inLibrary('one'), inLibrary('two')],
  });
  await expect.poll(() => said(link(container, 'installed'))).toBe('Installed, 1');
  expect(said(link(container, 'catalog'))).toBe('Catalog');
  expect(said(link(container, 'this-server'))).toBe('This server');
});

it('leaves a count of none out', async () => {
  unlock();
  const { container } = await draw(Nav, { library: [inLibrary('one')], catalog: catalogOf('one') });
  await expect.poll(() => said(link(container, 'catalog'))).toBe('Catalog, 1');
  expect(said(link(container, 'installed'))).toBe('Installed');
  expect(said(link(container, 'this-server'))).toBe('This server');
});

/** Two rows with forms and one with an info button, as a section holds them. */
const Rows = () => (
  <OneOpen>
    <SettingsCard here>
      <FormRow id="password" state="Its state">
        <input aria-label="Current password" />
      </FormRow>
      <FormRow id="passkeys" label="Manage" close="Close">
        <input aria-label="Passkey name" />
      </FormRow>
      <SettingRow id="lock-when-idle" state="Locks your vault" info="More about it." />
    </SettingsCard>
  </OneOpen>
);
const field = (label: string) =>
  document.querySelector<HTMLInputElement>(`[aria-label="${label}"]`);
const button = (name: string) =>
  [...document.querySelectorAll('button')].find(
    (each) => (each.getAttribute('aria-label') ?? each.textContent) === name,
  )!;

it('opens the row the address’s hash names, and one form at a time', async () => {
  const { router } = await draw(Rows, { at: '/settings/sign-in#password' });
  await expect.poll(() => field('Current password')).not.toBeNull();
  expect(document.activeElement).toBe(field('Current password'));
  expect(field('Passkey name')).toBeNull();

  await userEvent.click(button('Manage passkeys'));
  expect(field('Current password')).toBeNull();
  expect(document.activeElement).toBe(field('Passkey name'));
  // Escape closes it and gives the focus back to its button.
  await userEvent.keyboard('{Escape}');
  expect(field('Passkey name')).toBeNull();
  expect(document.activeElement).toBe(button('Manage passkeys'));

  // Another section closes what was open; a link with a hash opens its row.
  await userEvent.click(button('Change password'));
  expect(field('Current password')).not.toBeNull();
  await act(() => router.navigate({ to: '/settings/$', params: { _splat: 'account' } }));
  expect(field('Current password')).toBeNull();
  await act(() =>
    router.navigate({ to: '/settings/$', params: { _splat: 'sign-in' }, hash: 'passkeys' }),
  );
  await expect.poll(() => field('Passkey name')).not.toBeNull();
  expect(field('Current password')).toBeNull();
  // The section's own link, which has no hash, leaves the open form alone.
  await act(() => router.navigate({ to: '/settings/$', params: { _splat: 'sign-in' } }));
  expect(field('Passkey name')).not.toBeNull();
  // And a hash for another row there opens that one.
  await act(() =>
    router.navigate({ to: '/settings/$', params: { _splat: 'sign-in' }, hash: 'password' }),
  );
  await expect.poll(() => field('Current password')).not.toBeNull();
  expect(field('Passkey name')).toBeNull();
});

it('heads rows kept on this device, names each from the list, and keeps the rest behind an info button', async () => {
  const { container } = await draw(Rows);
  const card = container.querySelector('[role="group"]')!;
  expect(document.getElementById(card.getAttribute('aria-labelledby')!)!.textContent).toBe(
    'On this browser',
  );
  const row = container.querySelector<HTMLElement>('[data-setting="lock-when-idle"]')!;
  const heading = row.querySelector('h3')!;
  expect(heading.textContent).toBe('Lock when idle');
  expect(document.getElementById(heading.getAttribute('aria-describedby')!)!.textContent).toBe(
    'Locks your vault',
  );
  const about = button('About Lock when idle');
  expect(about.getAttribute('aria-expanded')).toBe('false');
  expect(row.textContent).not.toContain('More about it.');
  await userEvent.click(about);
  expect(about.getAttribute('aria-expanded')).toBe('true');
  expect(document.getElementById(about.getAttribute('aria-controls')!)!.textContent).toBe(
    'More about it.',
  );
  await userEvent.click(about);
  expect(row.textContent).not.toContain('More about it.');
});

/** A row holding what can't be shown again, as Two-factor sign-in holds new backup codes. */
let late: ((codes: string) => void) | null = null;
function Codes() {
  const [codes, setCodes] = useKeptInSettings<string | null>('codes', null);
  return (
    <>
      <button onClick={() => setCodes('1234-5678')}>{codes ?? 'No codes'}</button>
      {/* An answer that lands later, perhaps after this row went. */}
      <button onClick={() => (late = setCodes)}>Ask for more</button>
    </>
  );
}
/** Settings as its layout draws it: one provider around the list and the section. */
const Sections = () => {
  const signIn = useLocation({ select: (location) => location.pathname.endsWith('/sign-in') });
  return <OneOpen>{signIn ? <Codes /> : <p>Another screen</p>}</OneOpen>;
};

it('keeps what a row can’t show again while another section shows, and drops it with Settings', async () => {
  const { router, container } = await draw(Sections, { at: '/settings/sign-in' });
  await userEvent.click(button('No codes'));
  expect(button('1234-5678')).toBeDefined();
  await userEvent.click(button('Ask for more'));
  await act(() => router.navigate({ to: '/settings/$', params: { _splat: 'vault' } }));
  expect(container.textContent).toBe('Another screen');
  await act(() => router.navigate({ to: '/settings/$', params: { _splat: 'sign-in' } }));
  expect(button('1234-5678')).toBeDefined();
  // The answer asked for before the row went shows in the row drawn since.
  act(() => late?.('8765-4321'));
  expect(button('8765-4321')).toBeDefined();
  expect(button('1234-5678')).toBeUndefined();
  // Settings left and opened again starts afresh.
  for (const unmount of unmounts.splice(0)) unmount();
  await draw(Sections, { at: '/settings/sign-in' });
  expect(button('No codes')).toBeDefined();
});

it('wraps a long address in a row, clear of the row’s control', async () => {
  const { container } = await draw(() => (
    <div className="w-[358px]">
      <SettingsCard>
        <SettingRow
          id="email"
          state="operationsandcommunications@internationalmanufacturingcompany.example"
          action={<button className="w-20">Change</button>}
        />
      </SettingsCard>
    </div>
  ));
  const row = container.querySelector<HTMLElement>('[data-setting="email"]')!;
  const heading = row.querySelector('h3')!;
  const state = document.getElementById(heading.getAttribute('aria-describedby')!)!;
  const change = row.querySelector('button')!;
  // On more than one line, inside the card, and not under the button.
  expect(state.getBoundingClientRect().height).toBeGreaterThan(30);
  expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth);
  const text = state.getBoundingClientRect();
  const button = change.getBoundingClientRect();
  expect(text.right <= button.left || text.bottom <= button.top).toBe(true);
});
