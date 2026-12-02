import type { ClientContext, PageId, SpaceId } from '@wikistow/client';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { pageQuery, treeQuery } from '../src/data/queries.ts';
import { useOpenPageFollows } from '../src/data/tree-changes.ts';

// The open page follows its space's tree (#820): what opening it says is
// loaded again where the tree lists it otherwise, so the reading view
// shows a newer version and the draft view hears of someone else's save.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const ctx = {} as ClientContext;
const spaceId = 's-home' as SpaceId;
const pageId = 'p-self' as PageId;

type Heads = { draftHead: string | null; publishedHead: string | null; draftChanges: boolean };
type Entry = Heads & { permissionVersion: number };

const unmounts: (() => void)[] = [];
afterEach(() => {
  for (const unmount of unmounts.splice(0)) unmount();
});

/**
 * The page open, `editing` its draft or not, with its info as `load` says
 * it (counted in `loads`) and its space's tree listing `listed` (or not).
 */
async function open({
  editing = false,
  info,
  listed,
}: {
  editing?: boolean;
  info: Entry;
  listed: Entry | null;
}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let server = info;
  // A load waits while held, as one still running does.
  let gate: Promise<void> | null = null;
  const load = vi.fn(async () => {
    const answer = { permissionVersion: server.permissionVersion, heads: server };
    await gate;
    return answer;
  });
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
    useOpenPageFollows(ctx, spaceId, pageId, data, { editing });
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
  const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
  await settle();
  return {
    loads: () => load.mock.calls.length,
    /** Start loading the page now, the server as `on`, held until the returned function is called. */
    loading: (on: Entry) => {
      server = on;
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
      if (on) server = on;
      await act(async () => setTree(entry));
      await settle();
    },
    settle,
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

  it('loads again, while read, once the tree no longer lists it or its access changed', async () => {
    const page = await open({ info: V1, listed: V1 });
    await page.change({ ...V1, permissionVersion: 2 });
    expect(page.loads()).toBe(2);
    await page.change(null, { ...V1, permissionVersion: 2 });
    expect(page.loads()).toBeGreaterThan(2);
  });

  it('in the draft view, follows its heads only', async () => {
    const page = await open({ editing: true, info: V1, listed: V1 });
    await page.change({ ...V1, permissionVersion: 2 });
    await page.change(null);
    expect(page.loads()).toBe(1);
    await page.change(V2);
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
