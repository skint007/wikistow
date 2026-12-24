import {
  type ClientContext,
  InstallationId,
  type PageId,
  type RevisionId,
  type SpaceId,
  TrustStore,
  type UnlockedVault,
} from '@wikistow/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vite-plus/test';
import { publicLinksQuery, revisionQuery, treeQuery } from '../src/data/queries.ts';
import { PublicLinkDialog } from '../src/page/public-link.tsx';
import { vaultStore } from '../src/vault/store.ts';
import { pollActing } from './acting.ts';

// What a public copy shows of other pages is said before it goes up (ADR
// 0005): a version published meanwhile never goes up under the note of
// another (#1351).

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const fake = vi.hoisted(() => ({
  // Each version's text, and the one published now, by the server.
  versions: {} as Record<string, string>,
  published: 'r1',
  uploaded: [] as string[],
}));
vi.mock('@wikistow/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@wikistow/client')>();
  const opened = (revisionId: string) => ({
    revisionId,
    payload: { title: 'Seeds', markdown: fake.versions[revisionId] },
  });
  return {
    ...actual,
    pageOperations: {
      ...actual.pageOperations,
      openRevisionOf: async (_ctx: unknown, _page: unknown, _audience: string, id: string) => ({
        opened: { kind: 'current', payload: opened(id).payload },
      }),
    },
    publicLinkOperations: {
      ...actual.publicLinkOperations,
      list: async () => [{ pageId: 'seeds', id: null, live: false }],
      openPublished: async () => opened(fake.published),
      shareCopy: async (
        _ctx: unknown,
        _page: unknown,
        { published }: { published: { revisionId: string } },
      ) => void fake.uploaded.push(published.revisionId),
    },
  };
});

const ctx = {
  trust: new TrustStore(InstallationId.parse('test-installation')),
} as ClientContext;
const page = { spaceId: 'garden' as SpaceId, pageId: 'seeds' as PageId };
const VALUES = 'Sow by `=[[Beans]].due`.';
const LISTS = '```wikistow-query\n```';

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, staleTime: Infinity } },
});
let cleanup = () => {};
afterEach(() => {
  cleanup();
  queryClient.clear();
  fake.uploaded = [];
});

/** The tree answers that `revisionId` is the page's published version. */
const treeSays = (revisionId: string) =>
  queryClient.setQueryData(treeQuery(ctx, page.spaceId).queryKey, {
    pages: [{ id: page.pageId, publishedHead: revisionId as RevisionId }],
  } as never);

const note = () =>
  [...document.querySelectorAll('[role="note"]')].map((n) => n.textContent).join('\n');
const update = async () => {
  const found = () =>
    [...document.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === 'Update public page',
    );
  // Gone while the links load again.
  await pollActing(() => found()?.disabled).toBe(false);
  await act(async () => found()?.click());
};

it('refuses a version whose note isn’t the one shown', async () => {
  fake.versions = { r2: 'Nothing of others.', r3: VALUES, r4: LISTS };
  vaultStore.unlock(ctx, {} as UnlockedVault);
  treeSays('r2');
  await queryClient.fetchQuery(publicLinksQuery(ctx, page.spaceId));
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <PublicLinkDialog page={page} title="Seeds" open onOpenChange={() => {}} />
      </QueryClientProvider>,
    ),
  );
  cleanup = () => {
    act(() => root.unmount());
    container.remove();
  };
  // Its public copy is out of date, once the links have loaded.
  await pollActing(note).not.toBe('');
  const before = note();

  // A newer version than the tree knew of shows other pages' values: refused, and noted.
  fake.published = 'r3';
  await update();
  await pollActing(note).not.toBe(before);
  const values = note();
  expect(fake.uploaded).toEqual([]);

  // Another person publishes one that lists pages instead, and the tree hears of it.
  fake.published = 'r4';
  // Already opened, so the dialog has its text as soon as it hears of it.
  await queryClient.fetchQuery(revisionQuery(ctx, page, 'published', 'r4' as RevisionId));
  await act(async () => treeSays('r4'));
  await pollActing(() =>
    queryClient
      .getQueryCache()
      .find({
        queryKey: revisionQuery(ctx, page, 'published', 'r4' as RevisionId).queryKey,
      })
      ?.getObserversCount(),
  ).toBe(1);
  expect(note()).toBe(values);
  await update();
  await pollActing(note).not.toBe(values);
  expect(fake.uploaded).toEqual([]);

  // Its own note is on screen now, so it goes up.
  await update();
  await pollActing(() => fake.uploaded).toEqual(['r4']);
});
