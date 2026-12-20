// What the Page and Version screens show of signed text once whom the
// phone trusts narrows (#1348): a load overtaken by a narrowing runs
// again, and the pages on screen load again as it narrows.
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vite-plus/test';
import {
  askedUnder,
  checkedList,
  checkedNow,
  checkedOf,
  checkedUnder,
  givenUpOnNarrowing,
  recheckOnNarrowing,
  saidUnder,
  titled,
  titlesRead,
} from '../src/trust-checked.ts';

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
    const stop = recheckOnNarrowing(
      () => store,
      queries,
      () => (reset += 1),
    );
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
  type Listed = { pages: { title: string | null }[]; folders: string[] };
  const untitled = (data: Listed): Listed => ({
    ...data,
    pages: data.pages.map((page) => ({ ...page, title: null })),
  });
  /** A list that names a page, answered as `answer` says. */
  function list(
    store: ReturnType<typeof trust>,
    queries: QueryClient,
    answer: () => Promise<string>,
  ) {
    const observer = new QueryObserver(queries, {
      queryKey: ['tree', 's'],
      ...titled(
        () => store,
        async () => ({ pages: [{ title: await answer() }], folders: ['Garden'] }),
        untitled,
      ),
      retry: false,
    });
    return { observer, stop: observer.subscribe(() => {}) };
  }

  it('lose their titles at once as trust narrows, and keep the rest', async () => {
    const store = trust();
    const queries = new QueryClient();
    let loads = 0;
    let fails = false;
    const tree = list(store, queries, async () => {
      loads += 1;
      if (fails) throw new Error('offline');
      return `checked ${loads}`;
    });
    await vi.waitFor(() =>
      expect(tree.observer.getCurrentResult().data?.pages[0]?.title).toBe('checked 1'),
    );
    const stop = recheckOnNarrowing(() => store, queries);
    store.narrow();
    // Before its reload answers: no title checked before, its folders still there.
    expect(tree.observer.getCurrentResult().data).toEqual({
      pages: [{ title: null }],
      folders: ['Garden'],
    });
    await vi.waitFor(() =>
      expect(tree.observer.getCurrentResult().data?.pages[0]?.title).toBe('checked 2'),
    );
    // A reload that fails keeps the list, never the title before.
    fails = true;
    store.narrow();
    await vi.waitFor(() => expect(tree.observer.getCurrentResult().status).toBe('error'));
    expect(tree.observer.getCurrentResult().data?.pages[0]?.title).toBeNull();
    stop();
    tree.stop();
    queries.clear();
  });

  it('an answer read before trust narrowed loses its titles as it lands', async () => {
    for (const late of ['after the answer', 'before the answer'] as const) {
      const store = trust();
      const queries = new QueryClient();
      const answers: ((title: string) => void)[] = [];
      const tree = list(store, queries, () => new Promise((resolve) => answers.push(resolve)));
      await vi.waitFor(() => expect(answers).toHaveLength(1));
      const stop = recheckOnNarrowing(() => store, queries);
      if (late === 'after the answer') {
        // Answered, but not yet taken into the cache, as trust narrows.
        answers[0]?.('before');
        await Promise.resolve();
        store.narrow();
      } else {
        store.narrow();
        answers[0]?.('before');
      }
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(tree.observer.getCurrentResult().data?.pages[0]?.title ?? null).toBeNull();
      await vi.waitFor(() => expect(answers).toHaveLength(2));
      answers[1]?.('after');
      await vi.waitFor(() =>
        expect(tree.observer.getCurrentResult().data?.pages[0]?.title).toBe('after'),
      );
      stop();
      tree.stop();
      queries.clear();
    }
  });

  it('the same answer read again shows its titles again', async () => {
    const store = trust();
    const queries = new QueryClient();
    const tree = list(store, queries, async () => 'same');
    await vi.waitFor(() =>
      expect(tree.observer.getCurrentResult().data?.pages[0]?.title).toBe('same'),
    );
    const stop = recheckOnNarrowing(() => store, queries);
    store.narrow();
    expect(tree.observer.getCurrentResult().data?.pages[0]?.title).toBeNull();
    // Equal to the first answer, which structural sharing may hand back: noted afresh.
    await vi.waitFor(() =>
      expect(tree.observer.getCurrentResult().data?.pages[0]?.title).toBe('same'),
    );
    // Noted with what the phone trusts now, for a title it gives a route (`trustAt`).
    expect(checkedOf(tree.observer.getCurrentResult().data)).toBe(store.narrowed);
    expect(checkedOf(undefined)).toBeUndefined();
    stop();
    tree.stop();
    queries.clear();
  });
});

describe('a list stripped of its titles (#1463)', () => {
  const untitledList = (data: { title: string | null }) => ({ ...data, title: null });

  it('keeps the refusal that hides it', async () => {
    const store = trust();
    const queries = new QueryClient();
    let refuse = false;
    const observer = new QueryObserver(queries, {
      queryKey: ['tree', 's'],
      ...titled(
        () => store,
        async () => {
          if (refuse) throw new Error('403');
          return { title: 'old' };
        },
        untitledList,
      ),
      retry: false,
    });
    const stop = observer.subscribe(() => {});
    await vi.waitFor(() => expect(observer.getCurrentResult().data?.title).toBe('old'));
    refuse = true;
    await observer.refetch();
    expect(observer.getCurrentResult().status).toBe('error');
    const stopRecheck = recheckOnNarrowing(() => store, queries);
    store.narrow();
    // Still the refusal, its error kept, with nothing of the title.
    expect(observer.getCurrentResult().status).toBe('error');
    expect(observer.getCurrentResult().error).toBeInstanceOf(Error);
    expect(observer.getCurrentResult().data?.title).toBeNull();
    await vi.waitFor(() => expect(observer.getCurrentResult().isFetching).toBe(false));
    expect(observer.getCurrentResult().status).toBe('error');
    stopRecheck();
    stop();
    queries.clear();
  });

  it('isn’t given back by a load cancelled since', async () => {
    const store = trust();
    const queries = new QueryClient();
    const answers: ((title: string) => void)[] = [];
    let first = true;
    // Not on screen: a narrowing loads it again only once wanted.
    const tree = () =>
      queries.fetchQuery({
        queryKey: ['tree', 'o'],
        staleTime: 0,
        ...titled(
          () => store,
          () =>
            first
              ? ((first = false), Promise.resolve({ title: 'old' as string | null }))
              : new Promise<{ title: string | null }>((resolve) =>
                  answers.push((title) => resolve({ title })),
                ),
          untitledList,
        ),
      });
    await tree();
    const loading = tree().catch(() => undefined);
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    const stopRecheck = recheckOnNarrowing(() => store, queries);
    store.narrow();
    expect(queries.getQueryData<{ title: string | null }>(['tree', 'o'])?.title).toBeNull();
    // Given up, it puts back what it began with: stripped again.
    await queries.cancelQueries({ queryKey: ['tree', 'o'] });
    await loading;
    expect(queries.getQueryData<{ title: string | null }>(['tree', 'o'])?.title).toBeNull();
    stopRecheck();
    queries.clear();
  });

  it('is read again by what takes its titles, when a load it joined began before', async () => {
    const store = trust();
    const queries = new QueryClient();
    const answers: ((title: string) => void)[] = [];
    const options = {
      queryKey: ['tree', 's'],
      staleTime: Number.POSITIVE_INFINITY,
      ...titled(
        () => store,
        () =>
          new Promise<{ title: string | null }>((resolve) =>
            answers.push((title) => resolve({ title })),
          ),
        untitledList,
      ),
    };
    const stopRecheck = recheckOnNarrowing(() => store, queries);
    // The tree's first load, under way as trust narrows.
    const first = queries.fetchQuery(options);
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    store.narrow();
    // New comments reads it under the trust now, joining that load.
    const taken = checkedList(
      () => store,
      () => queries.fetchQuery(options),
    );
    answers[0]?.('OLD');
    await first;
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    answers[1]?.('NEW');
    expect((await taken).title).toBe('NEW');
    stopRecheck();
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

describe('a question naming pages its lists read (#1479)', () => {
  /** A list's answer, noted as the cache notes it (`titled`). */
  const listed = async (store: ReturnType<typeof trust>, title: string) => {
    const options = titled(
      () => store,
      async () => ({ pages: [{ title }] }),
      (data) => data,
    );
    return options.queryFn();
  };

  it('knows what trust its lists were read under', async () => {
    const store = trust();
    const read = titlesRead(() => store);
    await read.read(() => listed(store, 'A'));
    await read.read(() => listed(store, 'B'));
    expect(read.at()).toBe(0);
  });

  it('knows none once two lists were read under different trust', async () => {
    const store = trust();
    const read = titlesRead(() => store);
    await read.read(() => listed(store, 'A'));
    store.narrow();
    await read.read(() => listed(store, 'B'));
    expect(read.at()).toBeNull();
  });

  it('goes by what trust a list was read under, not what it is as it lands', async () => {
    const store = trust();
    const read = titlesRead(() => store);
    // The list was read, then trust narrowed as it came back.
    await read.read(async () => {
      const data = await listed(store, 'A');
      store.narrow();
      return data;
    });
    expect(read.at()).toBe(0);
    expect(checkedUnder(read.at() ?? -1, store.narrowed)).toBe(false);
  });

  it('goes by what trust a joined load began under, not the trust as it was joined', async () => {
    const store = trust();
    const read = titlesRead(() => store);
    // A tree's load began before the narrowing; the plugin's read joins it after.
    let answer!: () => void;
    const options = titled(
      () => store,
      () =>
        new Promise<{ pages: { title: string }[] }>(
          (resolve) => (answer = () => resolve({ pages: [{ title: 'A' }] })),
        ),
      (data) => data,
    );
    const running = options.queryFn();
    store.narrow();
    const joined = read.read(() => running);
    answer();
    await joined;
    expect(read.at()).toBe(0);
  });

  it('is given up at once where trust narrowed since, or the lists disagree', () => {
    const store = trust();
    const signal = new AbortController().signal;
    store.narrow();
    expect(givenUpOnNarrowing(() => store, 0, signal).signal.aborted).toBe(true);
    expect(givenUpOnNarrowing(() => store, null, signal).signal.aborted).toBe(true);
    expect(givenUpOnNarrowing(() => store, 1, signal).signal.aborted).toBe(false);
  });

  it('is given up as trust narrows while it is asked, or as its own signal aborts', () => {
    const store = trust();
    const unloads = new AbortController();
    const asked = givenUpOnNarrowing(() => store, 0, unloads.signal);
    expect(asked.signal.aborted).toBe(false);
    store.narrow();
    expect(asked.signal.aborted).toBe(true);
    const again = givenUpOnNarrowing(() => store, 1, unloads.signal);
    unloads.abort();
    expect(again.signal.aborted).toBe(true);
  });

  it('stops listening once stopped', () => {
    const store = trust();
    const asked = givenUpOnNarrowing(() => store, 0, new AbortController().signal);
    asked.stop();
    store.narrow();
    expect(asked.signal.aborted).toBe(false);
  });
});

describe('a line naming a page (#1479)', () => {
  const said = {
    message: 'Moved “Old” to the trash.',
    named: { trustAt: 0, untitled: 'Moved “Untitled” to the trash.' },
  };

  it('names it while trust stands as its title was checked', () => {
    expect(saidUnder(said, 0)).toBe('Moved “Old” to the trash.');
  });

  it('names none once trust narrowed', () => {
    expect(saidUnder(said, 1)).toBe('Moved “Untitled” to the trash.');
  });

  it('says what it says where it names no page', () => {
    expect(saidUnder({ message: 'Sorted.' }, 3)).toBe('Sorted.');
  });
});
