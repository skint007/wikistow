// A space's tree that loads while the queue of changes made offline can't be
// listed (#1625): they are laid over it when the queue reads again, so a folder's contents are right for its Delete.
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
import { followQueue, followUnreadTrees, queueQuery } from '../src/data/offline-changes.ts';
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
  const fails = {
    next: 0,
    waits: null as Promise<void> | null,
    /** What an entry read now waits for, before whoever reads it hears. */
    reads: null as Promise<void> | null,
  };
  const store = {
    ...memory,
    queue: {
      ...memory.queue,
      list: async () => {
        if (fails.waits) {
          const now = await memory.queue.list();
          await fails.waits;
          return now;
        }
        if (fails.next > 0) {
          fails.next -= 1;
          throw new Error('EBUSY');
        }
        return memory.queue.list();
      },
      read: async (name: string) => {
        const { reads } = fails;
        const item = await memory.queue.read(name);
        await reads;
        return item;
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
    followUnreadTrees(queryClient, ctx),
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
    /** Whether the tree's last load failed, as the app hears it. */
    failed: () => tree.getCurrentResult().isError,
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
    takeBack: (id: PageId) => keptContent.queue.discard({ kind: 'move', id }),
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
  const loads = server.loads;
  await vi.advanceTimersByTimeAsync(20_000);
  expect(inFolder()).toEqual([]);

  fails.next = 0;
  await vi.advanceTimersByTimeAsync(5_000);
  expect(inFolder()).toEqual([PAGE]);
  // The server is never asked for it.
  await vi.advanceTimersByTimeAsync(60_000);
  expect(server.loads).toBe(loads);
});

it('reads the queue again itself, where only the tree’s own read failed', async () => {
  const { queryClient, ctx, fails, settled, unread, inFolder, move } = await app();
  // Another tab's, whose message is still on its way.
  await move(PAGE);
  fails.next = 1;
  void queryClient.invalidateQueries({ queryKey: treeQuery(ctx, SPACE).queryKey });
  await settled();
  expect(unread()).toBe(false);
  expect(inFolder()).toEqual([]);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(inFolder()).toEqual([PAGE]);
});

it('leaves a load that runs alone, for whoever awaits it (#1606)', async () => {
  const { queryClient, ctx, fails, settled, inFolder, move, changed } = await app();
  await move(PAGE);
  fails.next = Infinity;
  changed(PAGE);
  await settled();
  // A copy just made reads the tree, whose answer takes a while.
  const answer = Promise.withResolvers<void>();
  server.answer = () => answer.promise;
  const awaited = queryClient.fetchQuery(treeQuery(ctx, SPACE));
  // Another joins it: a load cancelled for a new one fails only for those.
  const joined = queryClient.fetchQuery(treeQuery(ctx, SPACE));
  const loads = server.loads;
  fails.next = 0;
  await vi.advanceTimersByTimeAsync(5_000);
  answer.resolve();
  await expect(awaited).resolves.toBeDefined();
  await expect(joined).resolves.toBeDefined();
  await settled();
  // It read the queue as it began, too soon.
  await vi.advanceTimersByTimeAsync(5_000);
  expect(inFolder()).toEqual([PAGE]);
  expect(server.loads).toBe(loads);
});

it('leaves a tree loaded since it read the queue to the next try', async () => {
  const { queryClient, ctx, fails, settled, pages, trash, changed } = await app();
  fails.next = Infinity;
  void queryClient.invalidateQueries({ queryKey: treeQuery(ctx, SPACE).queryKey });
  await settled();
  // A try that reads the queue as it is, and hears of it late.
  fails.next = 0;
  const late = Promise.withResolvers<void>();
  fails.waits = late.promise;
  await vi.advanceTimersByTimeAsync(5_000);
  fails.waits = null;
  // Meanwhile a page is deleted, and the load for that can't read the queue.
  await trash(PAGE);
  fails.next = Infinity;
  changed(PAGE);
  await settled();
  expect(pages()).toEqual([PAGE, OTHER]);
  late.resolve();
  await vi.advanceTimersByTimeAsync(0);
  fails.next = 0;
  await vi.advanceTimersByTimeAsync(5_000);
  expect(pages()).toEqual([OTHER]);
});

it('leaves out a move taken back while it read the queue, though the tree’s load for that failed', async () => {
  const { fails, settled, failed, inFolder, move, takeBack, changed } = await app();
  await move(PAGE);
  fails.next = Infinity;
  changed(PAGE);
  await settled();
  // A try that reads the move, and hears of it late.
  fails.next = 0;
  const late = Promise.withResolvers<void>();
  fails.reads = late.promise;
  await vi.advanceTimersByTimeAsync(5_000);
  fails.reads = null;
  await takeBack(PAGE);
  server.answer = () => Promise.reject(new Error('500'));
  changed(PAGE);
  await settled();
  expect(failed()).toBe(true);
  late.resolve();
  await vi.advanceTimersByTimeAsync(0);
  expect(inFolder()).toEqual([]);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(inFolder()).toEqual([]);
});

it('goes on where the tree’s last load failed, and keeps that failure', async () => {
  const { queryClient, ctx, fails, settled, failed, inFolder, move, changed } = await app();
  await move(PAGE);
  fails.next = Infinity;
  changed(PAGE);
  await settled();
  server.answer = () => Promise.reject(new Error('500'));
  void queryClient.invalidateQueries({ queryKey: treeQuery(ctx, SPACE).queryKey });
  await settled();
  expect(failed()).toBe(true);
  fails.next = 0;
  await vi.advanceTimersByTimeAsync(5_000);
  expect(inFolder()).toEqual([PAGE]);
  // An open page tries such a tree again (`useOpenPageFollows`).
  expect(failed()).toBe(true);
});

it('goes on trying a tree left and shown again, whose load then is refused', async () => {
  const { fails, settled, inFolder, move, changed, leave, comeBack } = await app();
  await move(PAGE);
  fails.next = Infinity;
  changed(PAGE);
  await settled();
  leave();
  fails.next = 0;
  await vi.advanceTimersByTimeAsync(20_000);
  server.answer = () => Promise.reject(new Error('500'));
  comeBack();
  await settled();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(inFolder()).toEqual([PAGE]);
});

it('isn’t held up by a try whose read hangs', async () => {
  const { fails, settled, inFolder, move, changed } = await app();
  await move(PAGE);
  fails.next = Infinity;
  changed(PAGE);
  await settled();
  fails.next = 0;
  fails.waits = new Promise<never>(() => {});
  await vi.advanceTimersByTimeAsync(5_000);
  fails.waits = null;
  await vi.advanceTimersByTimeAsync(5_000);
  expect(inFolder()).toEqual([PAGE]);
});

it('keeps every page the server listed while a proxy answers for it', async () => {
  const { queryClient, ctx, fails, settled, pages, inFolder, move, trash, changed } = await app();
  await move(PAGE);
  fails.next = 1;
  void queryClient.invalidateQueries({ queryKey: treeQuery(ctx, SPACE).queryKey });
  await settled();
  // An answer, so the app stays online, but not the server's.
  server.refuses = new ApiError(502, 'unreadable-response', 'Bad Gateway');
  await vi.advanceTimersByTimeAsync(10_000);
  expect(pages()).toEqual([PAGE, OTHER]);
  expect(inFolder()).toEqual([PAGE]);
  // A page deleted then is gone at once.
  await trash(PAGE);
  changed(PAGE);
  await settled();
  expect(pages()).not.toContain(PAGE);
});
