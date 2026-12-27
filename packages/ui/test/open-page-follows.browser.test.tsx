import type { ClientContext, PageId, SpaceId } from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { pageQuery, treeQuery } from '../src/data/queries.ts';
import { useOpenPageFollows, type Following } from '../src/data/tree-changes.ts';
import { inTurn } from '../src/page/reading-changes-model.ts';
import { settle } from './settle.ts';

// The open page follows its space's tree (#820): what opening it says is
// loaded again where the tree lists it otherwise, so the reading view
// shows a newer version and the draft view hears of someone else's save.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

// The draft view's loads, which go around the page's query, ask the test's server too.
const server = vi.hoisted(() => ({ load: null as null | (() => Promise<unknown>) }));
vi.mock('../src/data/queries.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/data/queries.ts')>()),
  loadPageInfo: () => server.load!(),
}));

const ctx = {} as ClientContext;
const spaceId = 's-home' as SpaceId;
const pageId = 'p-self' as PageId;

type Heads = {
  draftHead: string | null;
  publishedHead: string | null;
  draftChanges: boolean;
  draftRestored?: boolean;
};
type Entry = Heads & { permissionVersion: number };

const unmounts: (() => void)[] = [];
afterEach(() => {
  for (const unmount of unmounts.splice(0)) unmount();
});

/**
 * The page open, `following` as given, with its info as `load` says it
 * (counted in `loads`, failing while `failing` is set) and its space's
 * tree listing `listed` (or not).
 */
async function open({
  following = 'reading',
  info,
  listed,
}: {
  following?: Following;
  info: Entry;
  listed: Entry | null;
}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let now = info;
  let failing: Error | null = null;
  let role = 'editor';
  // A load waits while held, as one still running does.
  let gate: Promise<void> | null = null;
  const load = vi.fn(async () => {
    const answer = { permissionVersion: now.permissionVersion, heads: now, role };
    await gate;
    if (failing) throw failing;
    return answer;
  });
  server.load = load;
  const setTree = (entry: Entry | null) =>
    client.setQueryData(treeQuery(ctx, spaceId).queryKey, {
      pages: entry ? [{ id: pageId, parentId: null, ...entry }] : [],
    } as never);
  setTree(listed);
  client.setQueryDefaults(treeQuery(ctx, spaceId).queryKey, { staleTime: Infinity });
  function Page() {
    const { data } = useQuery({
      queryKey: pageQuery(ctx, pageId).queryKey,
      queryFn: load,
      staleTime: Infinity,
    });
    useOpenPageFollows(ctx, spaceId, pageId, data, following);
    return null;
  }
  const container = document.createElement('div');
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <Page />
      </QueryClientProvider>,
    ),
  );
  unmounts.push(() => act(() => root.unmount()));
  // A short wait, not a signal: the hook loads in a loop of its own, outside
  // React Query, and React Query tells of a load a task later, so "nothing
  // more loads" has nothing to wait for. Positive checks would pass at once.
  await settle(20, { act: true });
  return {
    loads: () => load.mock.calls.length,
    /** Start loading the page now, the server as `on`, held until the returned function is called. */
    loading: (on: Entry) => {
      now = on;
      let release = () => {};
      gate = new Promise((resolve) => (release = resolve));
      void client.invalidateQueries({ queryKey: pageQuery(ctx, pageId).queryKey });
      return () => {
        gate = null;
        release();
      };
    },
    /** The server's page changes, and the tree lists it so, as a tree change loads it again. */
    change: async (entry: Entry | null, on = entry) => {
      if (on) now = on;
      await act(async () => setTree(entry));
      // As above: what loads, if anything, has no signal of its own.
      await settle(20, { act: true });
    },
    settle: () => settle(20, { act: true }),
    fail: (error: Error | null) => {
      failing = error;
    },
    becomes: (as: string) => {
      role = as;
    },
    shown: () => client.getQueryData(pageQuery(ctx, pageId).queryKey),
    error: () => client.getQueryState(pageQuery(ctx, pageId).queryKey)?.error ?? null,
  };
}

const V1: Entry = {
  permissionVersion: 1,
  draftHead: 'd1',
  publishedHead: 'p1',
  draftChanges: false,
};
const V2: Entry = { ...V1, draftHead: 'd2', publishedHead: 'p2' };

describe('the open page', () => {
  it('loads again once the tree lists a newer version, and only then', async () => {
    const page = await open({ info: V1, listed: V1 });
    expect(page.loads()).toBe(1);
    await page.change(V1);
    expect(page.loads()).toBe(1);
    await page.change(V2);
    expect(page.loads()).toBe(2);
    // Listed and loaded alike now: nothing more.
    await page.settle();
    expect(page.loads()).toBe(2);
  });

  it('loads again, while read, once a discard left the draft as the publication, or changed it after (#978)', async () => {
    const changed = { ...V1, draftChanges: true, draftRestored: false };
    const page = await open({ info: changed, listed: changed });
    // Discarded elsewhere: the draft head moves, which reading doesn't follow, but what it shows does.
    const discarded = { ...changed, draftHead: 'd2', draftRestored: true };
    await page.change(discarded);
    expect(page.loads()).toBe(2);
    expect(page.shown()).toMatchObject({ heads: { draftRestored: true } });
    const again = { ...changed, draftHead: 'd3' };
    await page.change(again);
    expect(page.loads()).toBe(3);
    expect(page.shown()).toMatchObject({ heads: { draftRestored: false } });
  });

  it('loads again, while read, once the tree no longer lists it or its access changed', async () => {
    const page = await open({ info: V1, listed: V1 });
    await page.change({ ...V1, permissionVersion: 2 });
    expect(page.loads()).toBe(2);
    await page.change(null, { ...V1, permissionVersion: 2 });
    expect(page.loads()).toBeGreaterThan(2);
  });

  it('in the draft view, follows its heads only', async () => {
    const page = await open({ following: 'draft', info: V1, listed: V1 });
    await page.change({ ...V1, permissionVersion: 2 });
    await page.change(null);
    expect(page.loads()).toBe(1);
    await page.change(V2);
    expect(page.loads()).toBe(2);
    expect(page.shown()).toEqual({ permissionVersion: 1, heads: V2, role: 'editor' });
  });

  it('in the draft view, keeps what it shows when a load fails', async () => {
    const page = await open({ following: 'draft', info: V1, listed: V1 });
    page.fail(new Error('The server failed'));
    await page.change(V2);
    expect(page.loads()).toBeGreaterThan(1);
    expect(page.shown()).toEqual({ permissionVersion: 1, heads: V1, role: 'editor' });
    expect(page.error()).toBeNull();
  });

  it('in the draft view, keeps what it shows over a load that would end editing', async () => {
    const page = await open({ following: 'draft', info: V1, listed: V1 });
    page.becomes('reader');
    await page.change({ ...V1, draftHead: null, draftChanges: false });
    expect(page.loads()).toBeGreaterThan(1);
    expect(page.shown()).toEqual({ permissionVersion: 1, heads: V1, role: 'editor' });
  });

  it('tries a failed load again after a pause, until it loads', async () => {
    const page = await open({ info: V1, listed: V1 });
    // Its pause on a faked clock, which still moves as time passes for the rest.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
    try {
      page.fail(new Error('The server failed'));
      await page.change(V2);
      expect(page.loads()).toBe(2);
      page.fail(null);
      await act(() => vi.advanceTimersByTimeAsync(4_000));
      expect(page.loads()).toBe(2);
      // Loaded again by 5.3 s, checked then without polling: a poll would let
      // the faked clock run on.
      await act(() => vi.advanceTimersByTimeAsync(1_300));
      expect(page.loads()).toBe(3);
      await expect.poll(page.shown).toEqual({ permissionVersion: 1, heads: V2, role: 'editor' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('while read, shows a failed load only where the page is gone', async () => {
    const page = await open({ info: V1, listed: V1 });
    page.fail(new Error('The server failed'));
    await page.change(V2);
    expect(page.error()).toBeNull();
    page.fail(new ApiError(404, 'not-found', 'Not found'));
    await page.change(null);
    expect(page.error()).toBeInstanceOf(ApiError);
  });

  it('doesn’t follow where it was told not to, as a draft opened for want of a publication', async () => {
    const page = await open({ following: null, info: V1, listed: V1 });
    await page.change(V2);
    await page.change(null);
    expect(page.loads()).toBe(1);
  });

  it('waits for a flush of the person’s own ticks to settle first', async () => {
    const page = await open({ info: V1, listed: V1 });
    let settle = () => {};
    void inTurn(ctx, pageId, () => new Promise<void>((resolve) => (settle = resolve)));
    await page.change(V2);
    expect(page.loads()).toBe(1);
    await act(async () => settle());
    await page.settle();
    expect(page.loads()).toBe(2);
  });

  it('waits for a load already running, as its own save starts one, rather than loading twice', async () => {
    const page = await open({ info: V1, listed: V1 });
    const release = page.loading(V2);
    await page.change(V2);
    expect(page.loads()).toBe(2);
    release();
    await page.settle();
    expect(page.loads()).toBe(2);
  });

  it('loads once more where the load running started before the change', async () => {
    const page = await open({ info: V1, listed: V1 });
    const release = page.loading(V1);
    await page.change(V2, null);
    release();
    await page.change(V2, V2);
    expect(page.loads()).toBe(3);
  });
});
