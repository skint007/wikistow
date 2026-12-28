// A space's tree that loads while the queue of changes waiting on this phone
// can't be listed (#1650): they are laid over it once the queue reads again.
import {
  FolderId,
  generateIdentity,
  IdentityId,
  InstallationId,
  keptOperations,
  memoryKeptStore,
  PageId,
  queueOperations,
  SpaceId,
  type ClientContext,
} from '@wikistow/client';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test';
import {
  followUnreadTree,
  followUnreadTrees,
  spaceTree,
  type SpaceTree,
} from '../src/space-tree.ts';
import { carryAsked, noteAsked, servedTree } from '../src/space-refusals.ts';
import { recheckOnNarrowing, titled, untitledTree } from '../src/trust-checked.ts';

const SPACE = SpaceId.parse('garden-space');
const FOLDER = FolderId.parse('beds');
const PAGE = PageId.parse('beans');
const node = (id: string) => ({ id, parentId: null, position: null, title: `Title of ${id}` });
const TREE = { space: null, folders: [node(FOLDER)], pages: [node(PAGE)], shares: [] };

const cleanups: (() => void)[] = [];
beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  vi.useRealTimers();
});

/** The tabs with the space's tree on screen, over a queue that can be made to fail. */
async function tabs() {
  const memory = memoryKeptStore();
  const queue = { fails: false, waits: null as Promise<void> | null };
  const keptContent = await keptOperations.KeptContent.open(
    {
      ...memory,
      queue: {
        ...memory.queue,
        // As Android has it: a folder that can't be listed is answered as empty.
        list: async () => (queue.fails ? [] : memory.queue.list()),
        listOrFail: async () => {
          if (queue.fails) throw new Error('Not listed');
          await queue.waits;
          return memory.queue.list();
        },
      },
    },
    {
      identity: generateIdentity({ id: IdentityId.parse('self'), kind: 'human' }),
      installationId: InstallationId.parse('test-installation'),
    },
  );
  const ctx = { keptContent } as unknown as ClientContext;
  const server = { loads: 0 };
  const tools = {
    ctx,
    library: {
      loadTree: async () => {
        server.loads += 1;
        return structuredClone(TREE) as never;
      },
      keptTree: () => Promise.reject(new keptOperations.NotKept()),
      keptSpaceList: () => {
        throw new keptOperations.NotKept();
      },
      withQueued: queueOperations.withQueued,
      NotKept: keptOperations.NotKept,
    },
  };
  // What the phone trusts, which nothing narrows here.
  const trust = () => ({ narrowed: 3, subscribe: () => () => {} });
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  // Noted with when the server gave it, as the Pages tab's tree is (`treeOptions`).
  const options = titled(
    trust,
    async () => {
      const loaded = await spaceTree(tools, SPACE, true);
      noteAsked(loaded, 1);
      return loaded;
    },
    untitledTree,
  );
  const tree = new QueryObserver(queries, {
    queryKey: ['tree', SPACE],
    ...options,
    structuralSharing: (before: unknown, next: unknown) => {
      const kept = options.structuralSharing(before, next);
      carryAsked(next, kept);
      return kept as SpaceTree;
    },
  });
  cleanups.push(
    tree.subscribe(() => {}),
    recheckOnNarrowing(trust, queries),
    followUnreadTrees(queries, tools),
  );
  const settled = () => vi.waitFor(() => expect(queries.isFetching()).toBe(0));
  await settled();
  return {
    tools,
    queue,
    server,
    settled,
    reload: () => void queries.invalidateQueries({ queryKey: ['tree', SPACE] }),
    move: () =>
      keptContent.queue.move({
        spaceId: SPACE,
        id: PAGE,
        node: 'page',
        name: 'Beans',
        parentId: FOLDER,
      }),
    page: () => tree.getCurrentResult().data?.pages[0],
    served: () => servedTree(tree.getCurrentResult().data!),
  };
}

it('shows a page moved offline where it went, once the queue reads again', async () => {
  const { queue, server, settled, reload, move, page, served } = await tabs();
  await move();
  queue.fails = true;
  reload();
  await settled();
  expect(page()?.parentId).toBeNull();
  await vi.advanceTimersByTimeAsync(20_000);
  expect(page()?.parentId).toBeNull();
  const { loads } = server;

  queue.fails = false;
  await vi.advanceTimersByTimeAsync(5_000);
  expect(page()?.parentId).toBe(FOLDER);
  // Its title was checked as the tree loaded, and stays; the server isn't asked again.
  expect(page()?.title).toBe('Title of beans');
  await vi.advanceTimersByTimeAsync(60_000);
  expect(server.loads).toBe(loads);
  // With the changes laid over it, it is the server's still (#1733).
  expect(served()).toBe(true);
});

it('lays them over the tree the editor read for its links, unless it asks for another meanwhile', async () => {
  const { tools, queue, move } = await tabs();
  await move();
  queue.fails = true;
  // The Pages tab's own tree has them: only the editor's read failed.
  let held: { tree: SpaceTree | null } = { tree: await spaceTree(tools, SPACE, true) };
  const take = vi.fn((tree: SpaceTree) => void (held = { tree }));
  cleanups.push(
    followUnreadTree(
      () => tools,
      SPACE,
      () => held,
      take,
    ),
  );
  await vi.advanceTimersByTimeAsync(5_000);
  expect(take).not.toHaveBeenCalled();

  // Asked for again as the queue is read: what was read may be out of date.
  queue.fails = false;
  const late = Promise.withResolvers<void>();
  queue.waits = late.promise;
  await vi.advanceTimersByTimeAsync(5_000);
  held = { ...held };
  queue.waits = null;
  late.resolve();
  await vi.advanceTimersByTimeAsync(0);
  expect(take).not.toHaveBeenCalled();

  await vi.advanceTimersByTimeAsync(5_000);
  expect(held.tree?.pages[0]?.parentId).toBe(FOLDER);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(take).toHaveBeenCalledTimes(1);
});
