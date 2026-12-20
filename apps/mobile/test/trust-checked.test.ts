// What the Page and Version screens show of signed text once whom the
// phone trusts narrows (#1348): a load overtaken by a narrowing runs
// again, and the pages on screen load again as it narrows.
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vite-plus/test';
import { checkedNow, checkedUnder, recheckOnNarrowing } from '../src/trust-checked.ts';

/** A trust store's narrowing, as `TrustStore` tells it. */
function trust() {
  const listeners = new Set<() => void>();
  return {
    narrowed: 0,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    narrow() {
      this.narrowed += 1;
      for (const listener of listeners) listener();
    },
  };
}

describe('a load of signed text', () => {
  it('ends checked under the keys trusted as it returns', async () => {
    const store = trust();
    const began: number[] = [];
    const loaded = await checkedNow(
      () => store,
      async (trustAt) => {
        began.push(trustAt);
        // Narrowed while the first load ran, after its check.
        if (began.length === 1) store.narrow();
        return trustAt;
      },
    );
    expect(began).toEqual([0, 1]);
    expect(loaded).toBe(1);
    expect(checkedUnder(loaded, store.narrowed)).toBe(true);
    expect(checkedUnder(0, store.narrowed)).toBe(false);
  });

  it('fails as its load does, whatever trust did meanwhile', async () => {
    const store = trust();
    const busy = new Error('429');
    await expect(
      checkedNow(
        () => store,
        async () => {
          store.narrow();
          throw busy;
        },
      ),
    ).rejects.toBe(busy);
  });
});

describe('the pages on screen', () => {
  it('load again as trust narrows, and nothing else does', async () => {
    const store = trust();
    const queries = new QueryClient();
    const loads = { page: 0, tree: 0 };
    const page = new QueryObserver(queries, {
      queryKey: ['page', 's', 'p', null],
      queryFn: async () => ++loads.page,
    });
    const tree = new QueryObserver(queries, {
      queryKey: ['tree', 's'],
      queryFn: async () => ++loads.tree,
    });
    const stopPage = page.subscribe(() => {});
    const stopTree = tree.subscribe(() => {});
    await queries.refetchQueries();
    const before = { ...loads };
    let reset = 0;
    const stop = recheckOnNarrowing(store, queries, () => (reset += 1));
    store.narrow();
    expect(reset).toBe(1);
    await vi.waitFor(() => expect(loads.page).toBe(before.page + 1));
    expect(loads.tree).toBe(before.tree);
    stop();
    const after = loads.page;
    store.narrow();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(loads.page).toBe(after);
    stopPage();
    stopTree();
    queries.clear();
  });
});
