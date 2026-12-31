import type { ClientContext, SpaceId } from '@wikistow/client';
import { QueryClient } from '@tanstack/react-query';
import { beforeEach, expect, it, vi } from 'vite-plus/test';

// Which tree New comments goes by (`newCommentsQuery`): a page it lacks has
// its comments left out (`commentOperations.newComments`).

const server = vi.hoisted(() => ({ loads: 0, answer: async (): Promise<string[]> => [] }));
vi.mock('@wikistow/client', async (original) => {
  const client = await original<typeof import('@wikistow/client')>();
  return {
    ...client,
    spaceOperations: {
      ...client.spaceOperations,
      loadTree: async () => {
        server.loads += 1;
        return { pages: (await server.answer()).map((id) => ({ id })), folders: [] };
      },
    },
    commentOperations: {
      ...client.commentOperations,
      // One new comment on each of two pages: those its tree lists show.
      newComments: async (
        _ctx: unknown,
        treeOf: (spaceId: string) => Promise<{ pages: { id: string }[] }>,
      ) => {
        const { pages } = await treeOf('space');
        return ['kept', 'not kept'].filter((id) => pages.some((page) => page.id === id));
      },
    },
  };
});

const { newCommentsQuery } = await import('../src/comments/queries.ts');
const { treeQuery } = await import('../src/data/queries.ts');

const ctx = {} as ClientContext;
const tree = treeQuery(ctx, 'space' as SpaceId);

/** The tree as read offline, from what the device keeps. */
function afterOffline() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, networkMode: 'always' } },
  });
  client.setQueryData(tree.queryKey, { pages: [{ id: 'kept' }], folders: [] } as never);
  return client;
}

beforeEach(() => {
  server.loads = 0;
  server.answer = async () => ['kept', 'not kept'];
});

it('loads a tree marked out of date again first (#1785)', async () => {
  const client = afterOffline();
  await client.invalidateQueries({ queryKey: tree.queryKey, refetchType: 'none' });
  expect(await client.fetchQuery(newCommentsQuery(ctx))).toEqual(['kept', 'not kept']);
});

it('waits for a tree loading again, as the open space’s does back online (#1785)', async () => {
  const client = afterOffline();
  let answer = (_pages: string[]) => {};
  server.answer = () => new Promise((resolve) => (answer = resolve));
  const loading = client.fetchQuery(tree);
  const comments = client.fetchQuery(newCommentsQuery(ctx));
  await vi.waitFor(() => expect(server.loads).toBe(1));
  answer(['kept', 'not kept']);
  await loading;
  expect(await comments).toEqual(['kept', 'not kept']);
  expect(server.loads).toBe(1);
});

it('goes by the tree the sidebar shows otherwise, without loading it again', async () => {
  const client = afterOffline();
  expect(await client.fetchQuery(newCommentsQuery(ctx))).toEqual(['kept']);
  expect(server.loads).toBe(0);
});
