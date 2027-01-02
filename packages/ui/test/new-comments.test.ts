import type { ClientContext, PageId, RevisionId, SpaceId } from '@wikistow/client';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { beforeEach, expect, it, vi } from 'vite-plus/test';

// Which tree New comments goes by (`newCommentsQuery`): a page it lacks has
// its comments left out (`commentOperations.newComments`).

const server = vi.hoisted(() => ({
  loads: 0,
  answer: async (): Promise<string[]> => [],
  treeOf: (ids: string[]) => ({
    pages: ids.map((id) => ({ id, title: id, region: { kind: 'owner' } })),
    folders: [],
  }),
}));
vi.mock('@wikistow/client', async (original) => {
  const client = await original<typeof import('@wikistow/client')>();
  return {
    ...client,
    spaceOperations: {
      ...client.spaceOperations,
      loadTree: async () => {
        server.loads += 1;
        return server.treeOf(await server.answer());
      },
    },
  };
});

const { newCommentsQuery } = await import('../src/comments/queries.ts');
const { newPayload, OWNER_REGION } = await import('@wikistow/client');
const { contentChanged } = await import('../src/data/content-changed.ts');
const { followRunning, treeQuery } = await import('../src/data/queries.ts');

// One new comment on each of two pages, deleted since, so no key is needed to show it.
const threads = ['kept', 'not kept'].map((pageId) => ({
  spaceId: 'space',
  pageId,
  thread: `on ${pageId}`,
  audience: 'draft',
  count: 1,
  latest: { commentId: `on ${pageId}`, sealed: null },
}));
const ctx = {
  api: { call: async () => ({ threads }) },
  spaces: new Map([['space', Promise.resolve({})]]),
  marks: {},
} as unknown as ClientContext;

/** Once New comments has its comments, which are there at once, and asks for the tree. */
const asked = () => new Promise((resolve) => setTimeout(resolve));

/** The pages whose new comments show, as New comments loads. */
const newComments = async (client: QueryClient) =>
  (await client.fetchQuery(newCommentsQuery(ctx))).map((row) => row.pageId);
const tree = treeQuery(ctx, 'space' as SpaceId);

/** The tree as read offline, from what the device keeps. */
function afterOffline() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, networkMode: 'always' } },
  });
  client.setQueryData(tree.queryKey, server.treeOf(['kept']) as never);
  return client;
}

beforeEach(() => {
  server.loads = 0;
  server.answer = async () => ['kept', 'not kept'];
});

it('loads a tree marked out of date again first (#1785)', async () => {
  const client = afterOffline();
  await client.invalidateQueries({ queryKey: tree.queryKey, refetchType: 'none' });
  expect(await newComments(client)).toEqual(['kept', 'not kept']);
});

it('waits for a tree loading again, as the open space’s does back online (#1785)', async () => {
  const client = afterOffline();
  let answer = (_pages: string[]) => {};
  server.answer = () => new Promise((resolve) => (answer = resolve));
  const loading = client.fetchQuery(tree);
  const comments = newComments(client);
  await vi.waitFor(() => expect(server.loads).toBe(1));
  answer(['kept', 'not kept']);
  await loading;
  expect(await comments).toEqual(['kept', 'not kept']);
  expect(server.loads).toBe(1);
});

for (const saves of [1, 8]) {
  it(`still ends when ${saves} drafts are saved as the tree loads (#1785)`, async () => {
    const client = afterOffline();
    const answers: (() => void)[] = [];
    server.answer = () =>
      new Promise((resolve) => answers.push(() => resolve(['kept', 'not kept'])));
    // The space on screen: a save loads its tree again.
    const stop = new QueryObserver(client, tree).subscribe(() => {});
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    const comments = newComments(client);
    await asked();
    let ended = false;
    void comments.finally(() => (ended = true));
    for (let save = 1; save <= saves; save++) {
      const loads = answers.length;
      void contentChanged(client, ctx, {
        saved: {
          spaceId: 'space' as SpaceId,
          pageId: 'kept' as PageId,
          basedOn: 'before' as RevisionId,
          revisionId: `saved ${save}` as RevisionId,
          payload: newPayload({ title: 'Kept', markdown: '' }),
          region: OWNER_REGION,
          updated: '2026-12-30T00:00:00.000Z',
        },
      });
      await vi.waitFor(() => expect(answers.length).toBeGreaterThan(loads));
    }
    for (const answer of answers) answer();
    await vi.waitFor(() => expect(ended).toBe(true));
    // Saved over and over, it goes by the tree as it was, then asks for a newer one (#1989).
    expect(await comments).toEqual(['kept', 'not kept']);
    stop();
  });
}

it('goes by the tree the sidebar shows otherwise, without loading it again', async () => {
  const client = afterOffline();
  client.setQueryData(tree.queryKey, server.treeOf(['kept', 'not kept']) as never);
  expect(await newComments(client)).toEqual(['kept', 'not kept']);
  expect(server.loads).toBe(0);
});

it('loads once a tree that lacks a page with a new comment, though not marked out of date (#1989)', async () => {
  const client = afterOffline();
  expect(await newComments(client)).toEqual(['kept', 'not kept']);
  expect(server.loads).toBe(1);
});

for (const shown of [true, false]) {
  it(`loads a tree again after one still loading from before the page was made, ${shown ? 'on' : 'off'} screen (#1989)`, async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, networkMode: 'always' } },
    });
    const answers: ((pages: string[]) => void)[] = [];
    server.answer = () => new Promise((resolve) => answers.push(resolve));
    // Its first load, slow, from before the tab was hidden.
    const stop = new QueryObserver(client, tree).subscribe(() => {});
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    if (!shown) stop();
    // Back in the tab: that load is followed by another (`useTreeChanges`),
    // and New comments loads, with one on a page made since.
    void followRunning(client, tree.queryKey);
    const comments = newComments(client);
    await asked();
    expect(answers).toHaveLength(1);
    answers[0]!(['kept']);
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    answers[1]!(['kept', 'not kept']);
    expect(await comments).toEqual(['kept', 'not kept']);
    await vi.waitFor(() => expect(client.isFetching()).toBe(0));
    // Not once more for New comments and once more for the sidebar.
    expect(server.loads).toBe(2);
    if (shown) stop();
  });
}
