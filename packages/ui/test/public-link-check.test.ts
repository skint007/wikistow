import { PageId, SpaceId, type ClientContext } from '@wikistow/client';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';

// Asking whether a page has a public link before publishing it from a
// tick or a rename (#984): the space's links load again whenever its tree
// changes (`useTreeChanges`), which may be the very save just made.

type Link = { pageId: PageId };

// Each load of the space's links waits until the test answers it.
const server = vi.hoisted(() => ({
  loads: [] as { answer: (links: Link[]) => void }[],
}));

vi.mock('@wikistow/client', async (actual) => {
  const real = await actual<typeof import('@wikistow/client')>();
  return {
    ...real,
    publicLinkOperations: {
      ...real.publicLinkOperations,
      list: () =>
        new Promise<Link[]>((resolve) => {
          server.loads.push({ answer: resolve });
        }),
    },
  };
});

const { hasPublicLink, publicLinksQuery } = await import('../src/data/queries.ts');

const ctx = {} as ClientContext;
const page = { spaceId: SpaceId.parse('home'), pageId: PageId.parse('shopping') };
const loads = () => server.loads.length;

afterEach(() => {
  server.loads.length = 0;
});

describe('hasPublicLink', () => {
  it('answers from the load that replaced the one it joined, as the tree changing starts one', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { queryKey } = publicLinksQuery(ctx, page.spaceId);
    // Shown, as the sidebar's markers show the links.
    queryClient.setQueryData(queryKey, []);
    const shown = new QueryObserver(queryClient, {
      ...publicLinksQuery(ctx, page.spaceId),
      staleTime: Infinity,
    });
    const stop = shown.subscribe(() => {});
    try {
      // The tree changed, as the save just made did: the links load again.
      void queryClient.invalidateQueries({ queryKey });
      await vi.waitFor(() => expect(loads()).toBe(1));
      // Asked while that load runs, which it joins.
      const asked = hasPublicLink(queryClient, ctx, page);
      // The tree changes again before it answers: another load replaces it.
      void queryClient.invalidateQueries({ queryKey });
      await vi.waitFor(() => expect(loads()).toBe(2));
      server.loads[1]?.answer([{ pageId: page.pageId }]);
      await expect(asked).resolves.toBe(true);
    } finally {
      stop();
      queryClient.clear();
    }
  });

  it('says no for a page the links don’t name', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const asked = hasPublicLink(queryClient, ctx, page);
    await vi.waitFor(() => expect(loads()).toBe(1));
    server.loads[0]?.answer([{ pageId: PageId.parse('other') }]);
    await expect(asked).resolves.toBe(false);
    queryClient.clear();
  });
});
