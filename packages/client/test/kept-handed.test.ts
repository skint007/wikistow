import { describe, expect, it } from 'vite-plus/test';
import {
  generateIdentity,
  IdentityId,
  InstallationId,
  keptOperations,
  memoryKeptStore,
  newId,
  SpaceId,
  type ClientContext,
} from '../src/index.ts';
import { serverSource } from '../src/operations/kept.ts';

// The keeper takes a tree the app listed just now rather than list it again
// (#943), unless what's kept on this device changed since that read started,
// as another tab's keeper kept a list or a tree: then that may be newer, and
// the keeper lists the tree itself.

const SPACE = newId(SpaceId);
const tree = (pageId: string) => ({
  space: null,
  shares: [],
  folders: [],
  pages: [{ id: pageId, parentId: null, position: null }],
  agentActivity: null,
});

function session(listed: string) {
  const asked: string[] = [];
  const ctx = {
    keptContent: { listed: () => listed },
    api: {
      call: async (route: { path: string }) => {
        asked.push(route.path);
        return tree('listed-again');
      },
    },
  } as unknown as ClientContext;
  return { ctx, asked };
}

const handed = (keptAs: string) => ({
  trees: new Map([[SPACE, Promise.resolve(tree('handed') as never)]]),
  keptAs,
});

describe('a keeper source given reads the app made', () => {
  it('takes the tree handed when nothing kept is newer', async () => {
    const { ctx, asked } = session('as before');
    const kept = await serverSource(ctx, handed('as before')).tree(SPACE);
    expect(kept?.pages.map((page) => page.id)).toEqual(['handed']);
    expect(asked).toEqual([]);
  });

  it('lists the tree again when what is kept changed since the read started', async () => {
    const { ctx, asked } = session('kept by another tab since');
    const kept = await serverSource(ctx, handed('as before')).tree(SPACE);
    expect(kept?.pages.map((page) => page.id)).toEqual(['listed-again']);
    expect(asked).toHaveLength(1);
  });

  it('lists the tree again when a change dropped it after the run began', async () => {
    const { ctx, asked } = session('as before');
    const reads = handed('as before');
    const source = serverSource(ctx, reads);
    await source.spaces().catch(() => {});
    reads.trees.clear();
    const kept = await source.tree(SPACE);
    expect(kept?.pages.map((page) => page.id)).toEqual(['listed-again']);
    expect(asked.filter((path) => path.includes('tree'))).toHaveLength(1);
  });
});

describe('what is kept, as two tabs share it', () => {
  // One person, in two tabs over the same store.
  const identity = generateIdentity({ kind: 'human', id: IdentityId.parse('kept-tabs') });
  const open = (store: ReturnType<typeof memoryKeptStore>) =>
    keptOperations.KeptContent.open(store, {
      identity,
      installationId: InstallationId.parse('kept-tabs-installation'),
    });
  const order = { homeId: null, spaceIds: [] };

  it('reads as before when nothing was kept since', async () => {
    const store = memoryKeptStore();
    const here = await open(store);
    await here.keepList({ spaces: [], order, shared: [] });
    const before = here.listed();
    await here.reload();
    expect(here.listed()).toBe(before);
  });

  it('differs once another tab kept only a list, or only a tree', async () => {
    const store = memoryKeptStore();
    const here = await open(store);
    const there = await open(store);
    await here.keepList({ spaces: [], order, shared: [] });
    await there.reload();
    const before = here.listed();
    await there.keepList({ spaces: [], order: { homeId: null, spaceIds: [SPACE] }, shared: [] });
    await here.reload();
    expect(here.listed()).not.toBe(before);

    const listedOnce = here.listed();
    await there.reload();
    await there.keepSpace(SPACE, {
      listedAt: new Date(0).toISOString(),
      tree: { space: null, shares: [], folders: [], pages: [], agentActivity: null },
      pages: new Map(),
    });
    await here.reload();
    expect(here.listed()).not.toBe(listedOnce);
  });

  it('has the keeper list again a tree handed before another tab kept', async () => {
    const store = memoryKeptStore();
    const here = await open(store);
    const there = await open(store);
    const reads = handed(here.listed());
    await there.keepList({ spaces: [], order, shared: [] });
    await here.reload();
    const { ctx, asked } = session('');
    const source = serverSource({ ...ctx, keptContent: here } as ClientContext, reads);
    const kept = await source.tree(SPACE);
    expect(kept?.pages.map((page) => page.id)).toEqual(['listed-again']);
    expect(asked).toHaveLength(1);
  });
});
