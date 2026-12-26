// A space's tree that loads while the queue of changes made offline can't be
// listed (#1625): it loads once more when the queue reads again, so a folder's contents are right for its Delete.
import {
  FolderId,
  generateIdentity,
  IdentityId,
  InstallationId,
  keptOperations,
  memoryKeptStore,
  PageId,
  SpaceId,
  type ClientContext,
} from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test';
import { connection } from '../src/data/connection.ts';
import { followQueue, followPartTrees, queueQuery } from '../src/data/offline-changes.ts';
import { treeQuery } from '../src/data/queries.ts';

/** The server's tree: how often it was asked, and what its answers wait for. */
const server = vi.hoisted(() => ({
  loads: 0,
  answer: null as (() => Promise<void>) | null,
  /** Why the server's own answer never comes; what's kept still loads. */
  refuses: null as Error | null,
}));
vi.mock(import('@wikistow/client'), async (original) => {
  const client = await original();
  const loadTree = async () => {
    server.loads += 1;
    if (server.refuses) throw server.refuses;
    await server.answer?.();
    return structuredClone(TREE) as never;
  };
  // This device keeps every page but one.
  const keptTree = async () => {
    await server.answer?.();
    return structuredClone({ ...TREE, pages: [node(PAGE)] }) as never;
  };
  return {
    ...client,
    spaceOperations: { ...client.spaceOperations, loadTree },
    keptOperations: { ...client.keptOperations, keptTree },
  };
});

const SPACE = SpaceId.parse('garden-space');
const FOLDER = FolderId.parse('beds');
const PAGE = PageId.parse('beans');
const OTHER = PageId.parse('soup');
const node = (id: string) => ({ id, parentId: null, position: null });
const TREE = {
  space: null,
  folders: [node(FOLDER)],
  pages: [node(PAGE), node(OTHER)],
  shares: [],
};

const cleanups: (() => void)[] = [];
beforeEach(() => {
  vi.useFakeTimers();
  server.loads = 0;
  server.answer = null;
  server.refuses = null;
});
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  vi.useRealTimers();
});

/** The app with the space's tree and the queue's list on screen, over a queue that can be made to fail. */
async function app() {
  const memory = memoryKeptStore();
  /** How many of the next listings fail. */
  const fails = { next: 0, when: null as (() => boolean) | null, hangs: false };
  const store = {
    ...memory,
    queue: {
      ...memory.queue,
      list: async () => {
        if (fails.hangs) return new Promise<never>(() => {});
        if (fails.when?.()) throw new Error('EBUSY');
        if (fails.next > 0) {
          fails.next -= 1;
          throw new Error('EBUSY');
        }
        return memory.queue.list();
      },
    },
  };
  const keptContent = await keptOperations.KeptContent.open(store, {
    identity: generateIdentity({ id: IdentityId.parse('self'), kind: 'human' }),
    installationId: InstallationId.parse('test-installation'),
  });
  const ctx = { keptContent } as unknown as ClientContext;
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tree = new QueryObserver(queryClient, treeQuery(ctx, SPACE));
  const waiting = new QueryObserver(queryClient, queueQuery(ctx));
  let leave = tree.subscribe(() => {});
  cleanups.push(
    () => leave(),
    waiting.subscribe(() => {}),
    followPartTrees(queryClient, ctx),
  );
  const settled = () => vi.waitFor(() => expect(queryClient.isFetching()).toBe(0));
  await settled();
  return {
    ctx,
    queryClient,
    fails,
    settled,
    /** The space goes off screen, and comes back. */
    leave: () => leave(),
    comeBack: () => void (leave = tree.subscribe(() => {})),
    unread: () => waiting.getCurrentResult().isError,
    /** Every page the sidebar shows. */
    pages: () => tree.getCurrentResult().data?.pages.map((page) => page.id),
    /** What the sidebar shows in the folder. */
    inFolder: () =>
      tree
        .getCurrentResult()
        .data?.pages.filter((page) => page.parentId === FOLDER)
        .map((page) => page.id),
    move: (id: PageId) =>
      keptContent.queue.move({ spaceId: SPACE, id, node: 'page', name: 'Moved', parentId: FOLDER }),
    trash: (id: PageId) =>
      keptContent.queue.delete({ spaceId: SPACE, id, node: 'page', name: 'Trashed' }),
    changed: (id: PageId) => followQueue(queryClient, ctx, { kind: 'changed', spaceId: SPACE, id }),
  };
}

it('shows a page moved offline where it went once the queue reads again', async () => {
  const { fails, settled, unread, inFolder, move, changed } = await app();
  await move(PAGE);
  fails.next = Infinity;
  changed(PAGE);
  await settled();
  expect(unread()).toBe(true);
  expect(inFolder()).toEqual([]);
  // Nothing more is asked of the server while the queue can't be read.
  const loads = server.loads;
  await vi.advanceTimersByTimeAsync(20_000);
  expect(server.loads).toBe(loads);

  fails.next = 0;
  await vi.advanceTimersByTimeAsync(5_000);
  await settled();
  expect(inFolder()).toEqual([PAGE]);
  // Once, and no more after it.
  expect(server.loads).toBe(loads + 1);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(server.loads).toBe(loads + 1);
});

it('reads the queue again itself, where only the tree’s own reads failed', async () => {
  const { queryClient, ctx, fails, settled, unread, inFolder, move } = await app();
  // Another tab's, whose message is still on its way.
  await move(PAGE);
  fails.next = 1;
  void queryClient.invalidateQueries({ queryKey: treeQuery(ctx, SPACE).queryKey });
  await settled();
  expect(unread()).toBe(false);
  expect(inFolder()).toEqual([]);
  await vi.advanceTimersByTimeAsync(5_000);
  await settled();
  expect(inFolder()).toEqual([PAGE]);
  expect(server.loads).toBe(3);
});

it('never cancels a load someone awaits (#1606)', async () => {
  const { queryClient, ctx, fails, settled, inFolder, move, changed } = await app();
  await move(PAGE);
  fails.next = Infinity;
  changed(PAGE);
  await settled();
  // A copy just made reads the tree, whose answer takes a while.
  const answer = Promise.withResolvers<void>();
  server.answer = () => answer.promise;
  const awaited = queryClient.fetchQuery(treeQuery(ctx, SPACE));
  const loads = server.loads;
  fails.next = 0;
  // Another joins it: a load cancelled for a new one fails only for those.
  const joined = queryClient.fetchQuery(treeQuery(ctx, SPACE));
  await vi.advanceTimersByTimeAsync(5_000);
  expect(server.loads).toBe(loads);
  answer.resolve();
  await expect(awaited).resolves.toBeDefined();
  await expect(joined).resolves.toBeDefined();
  await settled();
  // It read the queue as it began, too soon: one more load, and no others.
  await vi.advanceTimersByTimeAsync(60_000);
  await settled();
  expect(inFolder()).toEqual([PAGE]);
  expect(server.loads).toBe(loads + 1);
});

it('isn’t misled by a load replaced since, which read the queue', async () => {
  const { queryClient, ctx, fails, settled, inFolder, move, changed } = await app();
  // Reads the queue before the move, and its answer comes last.
  const late = Promise.withResolvers<void>();
  server.answer = () => late.promise;
  void queryClient.invalidateQueries({ queryKey: treeQuery(ctx, SPACE).queryKey });
  await vi.advanceTimersByTimeAsync(0);
  server.answer = null;
  await move(PAGE);
  fails.next = Infinity;
  changed(PAGE);
  await settled();
  expect(inFolder()).toEqual([]);
  late.resolve();
  await vi.advanceTimersByTimeAsync(0);
  fails.next = 0;
  await vi.advanceTimersByTimeAsync(5_000);
  await settled();
  expect(inFolder()).toEqual([PAGE]);
});

it('isn’t misled by a replaced load, where the one that replaced it failed', async () => {
  const { queryClient, ctx, fails, settled, inFolder, move, changed } = await app();
  await move(PAGE);
  fails.next = Infinity;
  changed(PAGE);
  await settled();
  expect(inFolder()).toEqual([]);
  // A load that reads the queue is replaced by one the server refuses, and ends last.
  fails.next = 0;
  const late = Promise.withResolvers<void>();
  server.answer = () => late.promise;
  const { queryKey } = treeQuery(ctx, SPACE);
  void queryClient.invalidateQueries({ queryKey });
  await vi.advanceTimersByTimeAsync(0);
  server.answer = () => Promise.reject(new Error('500'));
  void queryClient.invalidateQueries({ queryKey });
  await settled();
  late.resolve();
  await vi.advanceTimersByTimeAsync(0);
  expect(inFolder()).toEqual([]);
  // Refused again as it recovers: tried until one answers.
  await vi.advanceTimersByTimeAsync(5_000);
  await settled();
  expect(inFolder()).toEqual([]);
  server.answer = null;
  await vi.advanceTimersByTimeAsync(5_000);
  await settled();
  expect(inFolder()).toEqual([PAGE]);
});

it('loads at most once in five seconds where only the tree’s reads keep failing', async () => {
  const { queryClient, ctx, fails, settled, inFolder, move } = await app();
  await move(PAGE);
  // Each try lists the queue, then the load it starts fails to.
  let listings = 0;
  fails.when = () => listings++ % 2 === 0;
  void queryClient.invalidateQueries({ queryKey: treeQuery(ctx, SPACE).queryKey });
  await settled();
  const loads = server.loads;
  await vi.advanceTimersByTimeAsync(20_000);
  await settled();
  expect(inFolder()).toEqual([]);
  expect(server.loads).toBe(loads + 4);
  fails.when = null;
  await vi.advanceTimersByTimeAsync(5_000);
  await settled();
  expect(inFolder()).toEqual([PAGE]);
});

it('goes on trying a tree left and shown again, whose first load then is refused', async () => {
  const { fails, settled, inFolder, move, changed, leave, comeBack } = await app();
  await move(PAGE);
  fails.next = Infinity;
  changed(PAGE);
  await settled();
  leave();
  fails.next = 0;
  // Nobody looks at it, so nothing is asked.
  const loads = server.loads;
  await vi.advanceTimersByTimeAsync(20_000);
  expect(server.loads).toBe(loads);
  server.answer = () => Promise.reject(new Error('500'));
  comeBack();
  await settled();
  expect(inFolder()).toEqual([]);
  server.answer = null;
  await vi.advanceTimersByTimeAsync(5_000);
  await settled();
  expect(inFolder()).toEqual([PAGE]);
});

it('isn’t held up by a try whose read hangs', async () => {
  const { fails, settled, inFolder, move, changed } = await app();
  await move(PAGE);
  fails.next = Infinity;
  changed(PAGE);
  await settled();
  fails.next = 0;
  fails.hangs = true;
  await vi.advanceTimersByTimeAsync(5_000);
  fails.hangs = false;
  await vi.advanceTimersByTimeAsync(5_000);
  // Not `settled`: the queue's own list hangs too.
  await vi.waitFor(() => expect(inFolder()).toEqual([PAGE]));
});

it('shows the server’s tree when the app comes back online as it tries', async () => {
  const { queryClient, ctx, fails, settled, pages } = await app();
  const { queryKey } = treeQuery(ctx, SPACE);
  connection.lost();
  cleanups.push(() => connection.heard());
  fails.next = 1;
  void queryClient.invalidateQueries({ queryKey });
  await settled();
  expect(pages()).toEqual([PAGE]);
  const answer = Promise.withResolvers<void>();
  server.answer = () => answer.promise;
  await vi.advanceTimersByTimeAsync(5_000);
  // Back online while the kept tree loads: what follows that joins the load.
  connection.heard();
  void queryClient.invalidateQueries({ queryKey }, { cancelRefetch: false });
  answer.resolve();
  await settled();
  expect(pages()).toEqual([PAGE]);
  // Refused once, it is tried again.
  server.answer = () => Promise.reject(new Error('500'));
  await vi.advanceTimersByTimeAsync(5_000);
  await settled();
  server.answer = null;
  const loads = server.loads;
  await vi.advanceTimersByTimeAsync(60_000);
  await settled();
  expect(pages()).toEqual([PAGE, OTHER]);
  expect(server.loads).toBe(loads + 1);
});

it('keeps the server’s tree while a proxy answers for it, rather than what is kept', async () => {
  const { queryClient, ctx, fails, settled, pages, inFolder, move } = await app();
  await move(PAGE);
  fails.next = 1;
  void queryClient.invalidateQueries({ queryKey: treeQuery(ctx, SPACE).queryKey });
  await settled();
  expect(pages()).toEqual([PAGE, OTHER]);
  // An answer, so the app stays online, but not the server's.
  server.refuses = new ApiError(502, 'unreadable-response', 'Bad Gateway');
  await vi.advanceTimersByTimeAsync(10_000);
  await settled();
  expect(pages()).toEqual([PAGE, OTHER]);
  server.refuses = null;
  await vi.advanceTimersByTimeAsync(5_000);
  await settled();
  expect(pages()).toEqual([PAGE, OTHER]);
  expect(inFolder()).toEqual([PAGE]);
});

it('hides a page deleted while a proxy answers for the server, over the server’s tree', async () => {
  const { queryClient, ctx, fails, settled, pages, trash, changed } = await app();
  fails.next = 1;
  void queryClient.invalidateQueries({ queryKey: treeQuery(ctx, SPACE).queryKey });
  await settled();
  expect(pages()).toEqual([PAGE, OTHER]);
  server.refuses = new ApiError(502, 'unreadable-response', 'Bad Gateway');
  await vi.advanceTimersByTimeAsync(5_000);
  await settled();
  await trash(PAGE);
  changed(PAGE);
  await settled();
  // Not only gone: what isn't kept on this device still shows.
  expect(pages()).toEqual([OTHER]);
  await trash(OTHER);
  changed(OTHER);
  await settled();
  expect(pages()).toEqual([]);
});

it('hides a page deleted while a proxy answers for the server, over what is kept', async () => {
  const { queryClient, ctx, settled, pages, trash, changed } = await app();
  queryClient.removeQueries({ queryKey: treeQuery(ctx, SPACE).queryKey });
  server.refuses = new ApiError(502, 'unreadable-response', 'Bad Gateway');
  await queryClient.fetchQuery(treeQuery(ctx, SPACE));
  const shown = () =>
    queryClient.getQueryData(treeQuery(ctx, SPACE).queryKey)?.pages.map((page) => page.id);
  expect(shown()).toEqual([PAGE]);
  await trash(PAGE);
  changed(PAGE);
  await queryClient.fetchQuery(treeQuery(ctx, SPACE));
  await settled();
  expect(shown()).toEqual([]);
  // The server's own once it answers, and nothing asked after that.
  server.refuses = null;
  await queryClient.fetchQuery(treeQuery(ctx, SPACE));
  expect(shown()).toEqual([OTHER]);
  expect(pages()).toBeDefined();
});
