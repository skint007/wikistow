// What the Page and Version screens show of signed text once whom the
// phone trusts narrows (#1348): a load overtaken by a narrowing runs
// again, and the pages on screen load again as it narrows.
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vite-plus/test';
import { askedUnder, checkedNow, checkedUnder, recheckOnNarrowing } from '../src/trust-checked.ts';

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
    const loads = { page: 0, spaces: 0 };
    const page = new QueryObserver(queries, {
      queryKey: ['page', 's', 'p', null],
      queryFn: async () => ++loads.page,
    });
    const spaces = new QueryObserver(queries, {
      queryKey: ['spaces'],
      queryFn: async () => ++loads.spaces,
    });
    const stopPage = page.subscribe(() => {});
    const stopSpaces = spaces.subscribe(() => {});
    await queries.refetchQueries();
    const before = { ...loads };
    let reset = 0;
    const stop = recheckOnNarrowing(store, queries, () => (reset += 1));
    store.narrow();
    expect(reset).toBe(1);
    // The page keeps what it had beside its reload: the screen hides it by its count.
    expect(queries.getQueryData(['page', 's', 'p', null])).toBe(before.page);
    await vi.waitFor(() => expect(loads.page).toBe(before.page + 1));
    expect(loads.spaces).toBe(before.spaces);
    stop();
    const after = loads.page;
    store.narrow();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(loads.page).toBe(after);
    stopPage();
    stopSpaces();
    queries.clear();
  });
});

describe('the titles lists show (#1463)', () => {
  it('go as trust narrows, and come back only as loaded again', async () => {
    const store = trust();
    const queries = new QueryClient();
    let loads = 0;
    let fails = false;
    const tree = new QueryObserver(queries, {
      queryKey: ['tree', 's'],
      queryFn: async () => {
        loads += 1;
        if (fails) throw new Error('offline');
        return { title: `checked ${loads}` };
      },
      retry: false,
    });
    const stopTree = tree.subscribe(() => {});
    // Not on screen: dropped too, to load afresh when it is.
    queries.setQueryData(['trash'], [{ title: 'old' }]);
    queries.setQueryData(['new-comments'], [{ title: 'old' }]);
    queries.setQueryData(['tree', 'other'], { title: 'old' });
    await queries.refetchQueries({ queryKey: ['tree', 's'] });
    expect(tree.getCurrentResult().data).toEqual({ title: 'checked 1' });
    const stop = recheckOnNarrowing(store, queries);
    store.narrow();
    // At once, before its reload answers: no title checked before.
    expect(tree.getCurrentResult().data).toBeUndefined();
    expect(queries.getQueryData(['trash'])).toBeUndefined();
    expect(queries.getQueryData(['new-comments'])).toBeUndefined();
    expect(queries.getQueryData(['tree', 'other'])).toBeUndefined();
    await vi.waitFor(() => expect(tree.getCurrentResult().data).toEqual({ title: 'checked 2' }));
    // A reload that fails shows the failure, never the title before.
    fails = true;
    store.narrow();
    await vi.waitFor(() => expect(tree.getCurrentResult().status).toBe('error'));
    expect(tree.getCurrentResult().data).toBeUndefined();
    stop();
    stopTree();
    queries.clear();
  });

  it('a load under way as trust narrows gives nothing', async () => {
    const store = trust();
    const queries = new QueryClient();
    const answers: ((title: string) => void)[] = [];
    const tree = new QueryObserver(queries, {
      queryKey: ['tree', 's'],
      queryFn: () => new Promise<string>((resolve) => answers.push(resolve)),
    });
    const stopTree = tree.subscribe(() => {});
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    const stop = recheckOnNarrowing(store, queries);
    store.narrow();
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    // The first load, checked before, answers after the narrowing: not taken.
    answers[0]?.('before');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(tree.getCurrentResult().data).toBeUndefined();
    answers[1]?.('after');
    await vi.waitFor(() => expect(tree.getCurrentResult().data).toBe('after'));
    stop();
    stopTree();
    queries.clear();
  });
});

describe('a question an action asks', () => {
  it('is asked only while trust stands as the action began', async () => {
    const store = trust();
    const asked: string[] = [];
    const ask = askedUnder(
      () => store,
      store.narrowed,
      async (title: string) => {
        asked.push(title);
        return true;
      },
    );
    expect(await ask('Delete “Old”?')).toBe(true);
    store.narrow();
    expect(await ask('Delete “Old”?')).toBe(false);
    expect(asked).toEqual(['Delete “Old”?']);
  });
});
