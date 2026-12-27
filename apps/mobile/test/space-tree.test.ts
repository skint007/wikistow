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
import { followUnreadTrees, shownAnew, spaceTree } from '../src/space-tree.ts';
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
  const queue = { fails: false };
  const keptContent = await keptOperations.KeptContent.open(
    {
      ...memory,
      queue: {
        ...memory.queue,
        // As Android has it: a folder that can't be listed is answered as empty.
        list: async () => (queue.fails ? [] : memory.queue.list()),
        listOrFail: async () => {
          if (queue.fails) throw new Error('Not listed');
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
  const tree = new QueryObserver(queries, {
    queryKey: ['tree', SPACE],
    ...titled(trust, () => spaceTree(tools, SPACE, true), untitledTree),
  });
  cleanups.push(
    tree.subscribe(() => {}),
    recheckOnNarrowing(trust, queries),
    followUnreadTrees(queries, tools),
  );
  const settled = () => vi.waitFor(() => expect(queries.isFetching()).toBe(0));
  await settled();
  return {
    queries,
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
  };
}

it('shows a page moved offline where it went, once the queue reads again', async () => {
  const { queries, queue, server, settled, reload, move, page } = await tabs();
  await move();
  queue.fails = true;
  reload();
  await settled();
  expect(page()?.parentId).toBeNull();
  await vi.advanceTimersByTimeAsync(20_000);
  expect(page()?.parentId).toBeNull();
  const { loads } = server;
  // The editor's links and the New tab's places follow the trees so.
  const told = vi.fn();
  cleanups.push(queries.getQueryCache().subscribe((event) => shownAnew(event) && told()));

  queue.fails = false;
  await vi.advanceTimersByTimeAsync(5_000);
  expect(page()?.parentId).toBe(FOLDER);
  expect(told).toHaveBeenCalledTimes(1);
  // Its title was checked as the tree loaded, and stays; the server isn't asked again.
  expect(page()?.title).toBe('Title of beans');
  await vi.advanceTimersByTimeAsync(60_000);
  expect(server.loads).toBe(loads);
});
