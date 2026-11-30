import type { ClientContext, PluginApproval } from '@wikistow/client';
import {
  installedPlugin,
  libraryInstall,
  type PluginCandidate,
  type pluginRoutes,
} from '@wikistow/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useNavigate,
} from '@tanstack/react-router';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect } from 'vite-plus/test';
import { z } from 'zod';
import { aiStatusQuery } from '../src/ai/session.ts';
import { meQuery } from '../src/api.ts';
import { AppPluginsContext, type AppPlugins } from '../src/plugins/app-plugins.ts';
import { BuildAndTestSection } from '../src/plugins/build-and-test.tsx';
import { InstalledSection } from '../src/plugins/installed-list.tsx';
import { PluginPane } from '../src/plugins/installed-pane.tsx';
import {
  catalogQuery,
  libraryQuery,
  privatePluginsQuery,
  type LibraryPlugin,
  type LibraryVersion,
} from '../src/plugins/library.ts';
import { PluginsContext } from '../src/plugins/runtime.ts';
import type { AppPluginStore, LibraryRequest } from '../src/plugins/store.ts';
import { ThisServerSection } from '../src/plugins/this-server.tsx';
import { OneOpen } from '../src/settings/rows.tsx';
import { testRuntime, type TestPlugin } from './plugin-runtime.ts';

// Settings' Plugins sections that list what the account installed or what
// people on the server uploaded (Installed and a plugin's pane, This server,
// Build and test), drawn as the app draws them: over a real runtime and
// the in-memory store, with the account's approvals, the server's library
// and what it says of the catalog given by the test.

/** The session of the stand-in vault: no approvals of its own, so the library's key is always the same. */
export const CTX = {
  contacts: { book: { payloads: { private: { extensions: {} } } } },
} as unknown as ClientContext;

/** A hash made of one hex digit. */
export const hashOf = (digit: string) => digit.repeat(64);

export const manifestOf = (id: string, more: Partial<LibraryVersion['manifest']> = {}) =>
  ({
    id,
    name: id,
    version: '1.0.0',
    api: 1,
    styles: [],
    themes: [],
    access: 'none',
    blocks: [],
    ...more,
  }) as LibraryVersion['manifest'];

/** A library version of `id`, whose hash is `digit` repeated. */
export const versionOf = (
  id: string,
  digit: string,
  more: Partial<LibraryVersion['manifest']> = {},
): LibraryVersion => ({
  hash: hashOf(digit),
  manifest: manifestOf(id, more),
  files: [],
  size: 2048,
  uploadedAt: '2026-11-26T00:00:00.000Z',
});

/** A library plugin, its versions newest first. */
export const inLibrary = (
  id: string,
  versions: LibraryVersion[],
  more: Partial<LibraryPlugin> = {},
): LibraryPlugin => ({ id, owner: { name: 'Ada Lovelace' }, mine: false, versions, ...more });

export const catalogOf = (
  plugins: pluginRoutes.CatalogInfo['plugins'],
  pulled: pluginRoutes.CatalogInfo['pulled'] = [],
): pluginRoutes.CatalogInfo => ({
  following: true,
  fetchedAt: '2026-11-29T00:00:00.000Z',
  plugins,
  pulled,
  conflicts: [],
});

export const approvalOf = (id: string, digit: string, enabled = true): PluginApproval => ({
  id,
  hash: hashOf(digit),
  enabled,
  ownParts: [],
  access: [],
  settings: {},
});

type Drawn = {
  /** Where Settings opens. */
  at?: string;
  /** The plugins the runtime runs: library ones need an approval of their `key`. */
  plugins?: TestPlugin[];
  /** The account's approvals. One with no plugin running is known by the library alone. */
  approvals?: PluginApproval[];
  /** The server's library. Undefined leaves it unanswered. */
  library?: LibraryPlugin[];
  /**
   * What the server says of the catalog: by default, that none of the
   * library is the catalog's. Null leaves it for the test's `fetch` to answer.
   */
  catalog?: pluginRoutes.CatalogInfo | null;
  /** The person's own Only me plugins. */
  onlyMe?: string[];
  /** The desktop's folder installs, where the test stands in for it. */
  folders?: AppPluginStore['folders'];
  /** A browser's development folders, where the test stands in for them. */
  development?: AppPluginStore['development'];
  /** Whether the runtime starts in safe mode. */
  safeMode?: boolean;
  /** Whether the server has AI set up, and so a plugin workshop. */
  ai?: boolean;
  /** Whether the account is an administrator. */
  admin?: boolean;
};

/**
 * Draw Settings' Installed section and plugin panes, This server and Build
 * and test at `at`, as the app routes them. The store keeps the approvals
 * as the account's record does: on/off, removal and a new version approved
 * change them. A folder's candidate approved is installed as a folder
 * install, or as a development folder where it names one.
 */
export async function drawInstalled({
  at = '/settings/installed',
  plugins = [],
  approvals = [],
  library,
  catalog = catalogOf([]),
  onlyMe = [],
  folders = null,
  development = null,
  safeMode = false,
  ai = false,
  admin = false,
}: Drawn = {}) {
  const made = await testRuntime(plugins, { safeMode });
  let approved = [...approvals];
  const requests: LibraryRequest[] = [];
  const candidates: PluginCandidate[] = [];
  const store: AppPluginStore = {
    ...made.store,
    async approve(request) {
      if ('token' in request) {
        candidates.push(request);
        await made.store.approve(
          installedPlugin({
            manifest: request.manifest,
            key: request.token,
            development: request.development,
            library: false,
            enabled: true,
          }),
        );
        return;
      }
      requests.push(request);
      const before = approved.find(({ id }) => id === request.manifest.id);
      approved = [
        ...approved.filter((each) => each !== before),
        { ...approvalOf(request.manifest.id, '0', before?.enabled), hash: request.hash },
      ];
      await made.store.approve(
        libraryInstall(request.manifest, request.hash, before?.enabled ?? true),
      );
    },
    async enable(ref, on) {
      if (ref.library)
        approved = approved.map((each) => (each.id === ref.id ? { ...each, enabled: on } : each));
      await made.store.enable(ref, on);
    },
    async remove(ref) {
      if (ref.library) approved = approved.filter((each) => each.id !== ref.id);
      await made.store.remove(ref);
    },
    folders,
    development,
    approvals: () => approved,
  };
  const app = {
    store,
    runtime: { ...made.runtime, setSafeMode: made.setSafeMode },
  } as unknown as AppPlugins;

  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, retry: false } },
  });
  if (library) client.setQueryData(libraryQuery(CTX).queryKey, library);
  if (catalog) client.setQueryData(catalogQuery.queryKey, catalog);
  client.setQueryData(privatePluginsQuery.queryKey, new Set(onlyMe));
  client.setQueryData(aiStatusQuery.queryKey, { enabled: ai } as never);
  client.setQueryData(meQuery.queryKey, { account: { role: admin ? 'admin' : 'member' } } as never);

  const root = createRootRoute({
    component: () => (
      <OneOpen>
        <div data-settings-pane tabIndex={-1}>
          <Outlet />
        </div>
      </OneOpen>
    ),
  });
  const list = createRoute({
    getParentRoute: () => root,
    path: '/settings/installed',
    component: InstalledSection,
  });
  // As `routes/_app/settings/installed_.$pluginId.tsx` has it.
  const pane = createRoute({
    getParentRoute: () => root,
    path: '/settings/installed/$pluginId',
    validateSearch: z.object({
      from: z.literal('library').optional().catch(undefined),
      settings: z.literal('open').optional().catch(undefined),
    }),
    component: function Pane() {
      const { pluginId } = pane.useParams();
      const { from, settings } = pane.useSearch();
      const navigate = useNavigate();
      return (
        <PluginPane
          key={`${pluginId}:${from ?? ''}`}
          pluginId={pluginId}
          from={from}
          settings={settings === 'open'}
          onSettingsOpened={() =>
            // The pane's own address without the asking. This router isn't the app's, so its types don't fit.
            void navigate({
              to: '/settings/installed/$pluginId',
              params: { pluginId },
              search: from ? { from } : {},
              replace: true,
              resetScroll: false,
            } as never)
          }
        />
      );
    },
  });
  const appearance = createRoute({
    getParentRoute: () => root,
    path: '/settings/appearance',
    component: () => <h2>Appearance</h2>,
  });
  const section = (path: string, component: () => React.ReactNode) =>
    createRoute({ getParentRoute: () => root, path, component });
  const router = createRouter({
    routeTree: root.addChildren([
      list,
      pane,
      appearance,
      section('/settings/this-server', () => <ThisServerSection />),
      section('/settings/build-and-test', () => <BuildAndTestSection />),
      section('/settings/catalog', () => <h2>Catalog</h2>),
      section('/workshop', () => <h2>Plugin workshop</h2>),
    ]),
    history: createMemoryHistory({ initialEntries: [at] }),
  });
  const container = document.createElement('div');
  document.body.prepend(container);
  const react = createRoot(container);
  await act(async () =>
    react.render(
      <QueryClientProvider client={client}>
        <AppPluginsContext value={app}>
          <PluginsContext value={made.runtime}>
            <RouterProvider router={router} />
          </PluginsContext>
        </AppPluginsContext>
      </QueryClientProvider>,
    ),
  );
  let mounted = true;
  const unmount = () => {
    if (!mounted) return;
    mounted = false;
    act(() => react.unmount());
    container.remove();
  };
  await expect.poll(() => container.firstElementChild).not.toBeNull();
  return { ...made, store, router, client, container, unmount, requests, candidates };
}

/** An element's text with its spaces tidied. */
export const said = (element: Element | null | undefined) =>
  (element?.textContent ?? '').replace(/\s+/g, ' ').trim();
