import {
  generateIdentity,
  IdentityId,
  InstallationId,
  newContactsPayloads,
  newPayload,
  OWNER_REGION,
  RevisionCache,
  RevisionId,
  TrustStore,
  type ClientContext,
  type PageId,
  type SpaceId,
  type UnlockedVault,
} from '@wikistow/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { page as screen } from 'vite-plus/test/browser/context';
import { afterEach, beforeAll, expect, it, vi } from 'vite-plus/test';
import { treeQuery } from '../src/data/queries.ts';
import { HistorySheet } from '../src/page/history-sheet.tsx';
import { AppPluginsContext, startAppPlugins } from '../src/plugins/app-plugins.ts';
import { PluginsContext } from '../src/plugins/runtime.ts';
import { Route as PageRoute } from '../src/routes/_app/_vault/s/$spaceId/p/$pageId.tsx';
import { vaultStore } from '../src/vault/store.ts';

// An unpublished page's earlier versions, opened from History (#1331): the
// page shows the one its address names, not its draft, which is a pill away.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const SPACE = 's-garden' as SpaceId;
const PAGE = 'p-plan' as PageId;
const V1 = RevisionId.parse('01J00000000000000000000001');
const V2 = RevisionId.parse('01J00000000000000000000002');
const DRAFT = RevisionId.parse('01J00000000000000000000003');

/** The page's publication as its info has it now; none while unpublished. */
const page = vi.hoisted(() => ({ publishedHead: null as string | null }));

const self = generateIdentity({ id: IdentityId.parse('self'), kind: 'human' });

vi.mock('@wikistow/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@wikistow/client')>();
  return {
    ...actual,
    pageOperations: {
      ...actual.pageOperations,
      openRevisionOf: async (_ctx: unknown, _page: unknown, audience: string, id: string) => {
        // As the client refuses one of the other audience.
        if (audience !== (id === DRAFT ? 'draft' : 'published')) throw new Error('Wrong audience');
        return {
          revisionId: id,
          region: OWNER_REGION,
          record: { authorId: 'self' },
          opened: {
            kind: 'current',
            payload: newPayload({ title: 'Plan', markdown: `The text of ${id}.` }),
          },
        };
      },
      loadPage: async () => ({
        role: 'editor',
        canPublish: true,
        parentId: null,
        permissionVersion: 1,
        readerHistoryFrom: null,
        agentEdit: null,
        heads: {
          draftHead: DRAFT,
          publishedHead: page.publishedHead,
          publishedCount: 2,
          draftChanges: false,
        },
      }),
      loadHistory: async () =>
        [V2, V1].map((revisionId, i) => ({
          revisionId,
          publishedSeq: 2 - i,
          publishedAt: '2026-12-24T09:00:00.000Z',
          publisher: { identityId: self.public.id, name: 'Me', agentName: null, personId: null },
        })),
      versionChanges: async () => new Map(),
    },
  };
});

beforeAll(() => screen.viewport(1280, 800));

const trust = new TrustStore(InstallationId.parse('test-installation'));
trust.pinSelf(self);
const ctx = {
  installationId: InstallationId.parse('test-installation'),
  identity: self,
  trust,
  revisions: new RevisionCache(),
  keyring: { wipe() {} },
  spaces: new Map(),
  contacts: { book: { mark: null, payloads: newContactsPayloads() } },
  api: { call: () => new Promise(() => {}) },
} as unknown as ClientContext;
vaultStore.unlock(ctx, { accountId: 'account' } as unknown as UnlockedVault);

const unmounts: (() => void)[] = [];
afterEach(() => {
  page.publishedHead = null;
  for (const unmount of unmounts.splice(0)) unmount();
});

/** The app at the page's address with `search`, drawing `body` in place of the page if given. */
async function mount(search: string, body?: ReactNode) {
  const queries = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  queries.setQueryData(treeQuery(ctx, SPACE).queryKey, {
    space: { role: 'editor', canPublish: true, metadata: null },
    shares: [],
    folders: [],
    pages: [],
  } as never);
  const plugins = startAppPlugins(queries);
  const rootRoute = createRootRoute({ component: Outlet });
  const app = createRoute({ getParentRoute: () => rootRoute, id: '_app' });
  const vault = createRoute({ getParentRoute: () => app, id: '_vault' });
  const at = {
    id: '/s/$spaceId/p/$pageId',
    path: '/s/$spaceId/p/$pageId',
    getParentRoute: () => vault,
  };
  const shown = body
    ? createRoute({ getParentRoute: () => vault, path: at.path, component: () => body })
    : PageRoute.update(at as never);
  const router = createRouter({
    routeTree: rootRoute.addChildren([app.addChildren([vault.addChildren([shown as never])])]),
    history: createMemoryHistory({ initialEntries: [`/s/${SPACE}/p/${PAGE}${search}`] }),
  });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <AppPluginsContext value={plugins}>
        <PluginsContext value={plugins.runtime}>
          <QueryClientProvider client={queries}>
            <RouterProvider router={router as never} />
          </QueryClientProvider>
        </PluginsContext>
      </AppPluginsContext>,
    ),
  );
  unmounts.push(() => {
    act(() => root.unmount());
    container.remove();
  });
  return { search: () => router.state.location.search };
}

it('shows the version its address names, with a way back to the draft', async () => {
  const { search } = await mount(`?rev=${V1}`);
  await expect.element(screen.getByText(`The text of ${V1}.`)).toBeVisible();
  await expect.element(screen.getByText('Older version')).toBeVisible();
  await expect.element(screen.getByText('✎ Unpublished')).toBeVisible();
  await screen.getByRole('button', { name: /Draft ›/ }).click();
  await expect.poll(search).toEqual({ view: 'draft' });
});

it('opens each version from the draft’s History by its address, the newest too', async () => {
  const { search } = await mount(
    '?view=draft',
    <HistorySheet
      ctx={ctx}
      page={{ spaceId: SPACE, pageId: PAGE }}
      open
      onOpenChange={() => {}}
      canRestore
      showing={null}
    />,
  );
  const view = screen.getByRole('button', { name: 'View', exact: true });
  await expect.poll(() => view.elements().length).toBe(2);
  await view.nth(0).click();
  await expect.poll(search).toEqual({ rev: V2 });
});

it('opens the version pressed, not one published before History lists it', async () => {
  // Someone published a third version, which the page's info has and History doesn't yet.
  page.publishedHead = '01J00000000000000000000004';
  const { search } = await mount(
    `?rev=${V1}`,
    <HistorySheet
      ctx={ctx}
      page={{ spaceId: SPACE, pageId: PAGE }}
      open
      onOpenChange={() => {}}
      canRestore
      showing={V1}
    />,
  );
  const view = screen.getByRole('button', { name: 'View', exact: true });
  await expect.poll(() => view.elements().length).toBe(1);
  await view.click();
  await expect.poll(search).toEqual({ rev: V2 });
});
