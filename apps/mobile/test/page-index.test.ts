import { READ_AGAIN_MS } from '@wikistow/client/unread-changes';
import { describe, expect, it, vi } from 'vite-plus/test';

// The hook is React Navigation's, which Node doesn't load; the index itself needs none of it.
vi.mock('@react-navigation/native', () => ({ useFocusEffect: () => {} }));

const { PhoneIndex } = await import('../src/screens/page-index.ts');

type Build = {
  kept: unknown;
  /** What it takes headings' names from (#1355). */
  named: unknown;
  from: string;
  signal: AbortSignal;
  finish: (index: unknown) => void;
};

/** A session's index whose builds wait until told, noting what each was given. */
function harness({ online = true }: { online?: boolean } = {}) {
  const builds: Build[] = [];
  const library = {
    indexSpaces: (
      _ctx: unknown,
      options: { kept: unknown; named: unknown; from: string; signal: AbortSignal },
    ) =>
      new Promise((resolve) => {
        const { kept, named, from, signal } = options;
        builds.push({ kept, named, from, signal, finish: resolve });
      }),
    keptPages: (index: unknown) => ({ from: index }),
    updateIndex: async (_ctx: unknown, index: unknown) => index,
    asQueued: (index: unknown) => index,
    readWikilinksHere: () => [],
  };
  const tools = {
    // Offline, from what the phone keeps.
    ctx: online
      ? {}
      : {
          keptContent: {
            spaceIds: () => [],
            queue: {
              drafts: async () => [],
              entriesOrFail: async () => [],
              subscribe: () => () => {},
            },
          },
        },
    library,
    connection: { get: () => ({ online }), subscribe: () => () => {} },
    signedOut: () => {},
  };
  // The query cache's listener: a tree marked changed, as after a plugin's write.
  let heard: ((event: unknown) => void) | null = null;
  const queries = {
    getQueryCache: () => ({
      subscribe: (listener: (event: unknown) => void) => {
        heard = listener;
        return () => {};
      },
    }),
  };
  const index = new PhoneIndex(() => tools as never, queries as never);
  const changed = () =>
    heard?.({
      type: 'updated',
      action: { type: 'invalidate' },
      query: { queryKey: ['tree', 's'] },
    });
  return { index, builds, changed };
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

/** An index holding one page, named `name`, for what reads it through `latest`. */
const made = (name: string) => {
  const entry = { spaceId: 's', pageId: name, revisionId: 'r', draft: false, unpublished: false };
  return { list: () => [entry], linksTo: () => [], page: () => entry, readHeadings: read(0) };
};
/** Reads none of its headings' names, as when there are none to read. */
function read(count: number) {
  return async () => count;
}
/** An index known by its name alone. */
const plain = (name: string) => ({ name, readHeadings: read(0) });
/** Which made index a plugin was given. */
const named = (index: unknown) => (index as ReturnType<typeof made>).list()[0]!.pageId;

describe('the phone’s search index, reset', () => {
  it('gives up a build under way, and what it built never shows', async () => {
    const { index, builds } = harness();
    const before = plain('before');
    index.want();
    expect(builds).toHaveLength(1);
    index.reset();
    expect(builds[0]!.signal.aborted).toBe(true);
    // Built afresh at once, as it is wanted.
    expect(builds).toHaveLength(2);
    builds[0]!.finish(before);
    await settled();
    expect(index.get().indexing).toEqual({ state: 'building' });
    builds[1]!.finish(plain('after'));
    await settled();
    expect(index.get().indexing).toMatchObject({ state: 'ready', index: { name: 'after' } });
  });

  it('takes nothing again from the index built before it', async () => {
    const { index, builds } = harness();
    const before = plain('before');
    const stop = index.want();
    builds[0]!.finish(before);
    await settled();
    // A later build reads again what the last one read.
    index.build();
    expect(builds[1]!.kept).toEqual({ from: before });
    builds[1]!.finish(before);
    await settled();
    stop();
    index.reset();
    // Not wanted: nothing is shown, and it builds from nothing when next wanted.
    expect(index.get().indexing).toBeNull();
    expect(builds).toHaveLength(2);
    index.want();
    expect(builds[2]!.kept).toBeNull();
    expect(builds[2]!.named).toBeNull();
  });

  // Rather than read every page's names again at each rebuild (#1355).
  it('takes headings’ names from the index built before it, offline too', async () => {
    const { index, builds } = harness({ online: false });
    const before = plain('before');
    index.want();
    expect(builds[0]).toMatchObject({ from: 'kept', kept: null, named: null });
    builds[0]!.finish(before);
    await settled();
    index.build();
    // Nothing else is taken again offline, but the names are.
    expect(builds[1]).toMatchObject({ from: 'kept', kept: null, named: { from: before } });
  });

  it('gives a plugin the index built after what changed, and refuses one that fails', async () => {
    const { index, builds, changed } = harness();
    const stop = index.want();
    expect(builds).toHaveLength(1);
    // Changed while the first is built: given only one built after the change.
    changed();
    let given: unknown = null;
    const latest = index.latest().then((built) => (given = named(built)));
    index.build();
    builds[0]!.finish(made('first'));
    await settled();
    expect(given).toBeNull();
    builds[1]!.finish(made('second'));
    await latest;
    expect(given).toBe('second');
    // Built and nothing changed since: given at once, building nothing.
    expect(named(await index.latest())).toBe('second');
    expect(builds).toHaveLength(2);
    index.reset();
    const failing = index.latest();
    builds[2]!.finish(Promise.reject(new Error('no server')));
    await expect(failing).rejects.toThrow('no server');
    // Ended with the session: what still waits is refused.
    const waiting = index.latest();
    index.end();
    await expect(waiting).rejects.toThrow('The session ended');
    stop();
  });

  it('gives what waits an index built since it asked, however the changes run on', async () => {
    const { index, builds, changed } = harness();
    const stop = index.want();
    builds[0]!.finish(made('first'));
    await settled();
    // A plugin wrote: the tree is marked changed, so the index shown is old.
    changed();
    const latest = index.latest();
    // Built afresh, and changes keep coming while each build runs.
    index.build();
    changed();
    builds[1]!.finish(made('second'));
    await settled();
    expect(named(await latest)).toBe('second');
    stop();
  });
});

// What `[[Page#` offers is read after the index is built (#1355).
describe('the phone’s search index, its headings', () => {
  /** An index whose headings' names are read when told, noting what stops it. */
  const reading = () => {
    let done: (count: number) => void = () => {};
    const signals: AbortSignal[] = [];
    const index = {
      readHeadings: ({ signal }: { signal: AbortSignal }) => {
        signals.push(signal);
        return new Promise<number>((resolve) => (done = resolve));
      },
    };
    return { index, signals, done: (count: number) => done(count) };
  };

  it('shows the index first, then says once its names are read', async () => {
    const { index, builds } = harness();
    index.want();
    const first = reading();
    builds[0]!.finish(first.index);
    await settled();
    expect(index.get()).toMatchObject({ indexing: { state: 'ready' }, named: 0 });
    first.done(3);
    await settled();
    expect(index.get().named).toBe(1);
  });

  it('reads a page’s first as a link asks, and says so', async () => {
    const { index, builds } = harness();
    index.want();
    const asked: string[] = [];
    const built = {
      ...reading().index,
      readHeadingsOf: async (_spaceId: string, pageId: string) => (asked.push(pageId), true),
    };
    builds[0]!.finish(built);
    await settled();
    index.readHeadingsOf('s' as never, 'plan' as never);
    await settled();
    expect(asked).toEqual(['plan']);
    expect(index.get().named).toBe(1);
  });

  it('says nothing when none were read, and gives up reading for an index replaced or reset', async () => {
    const { index, builds } = harness();
    index.want();
    const first = reading();
    builds[0]!.finish(first.index);
    await settled();
    first.done(0);
    await settled();
    expect(index.get().named).toBe(0);
    // A newer index shown: the older one's reading is given up, and says nothing.
    index.build();
    const second = reading();
    builds[1]!.finish(second.index);
    await settled();
    index.build();
    const third = reading();
    builds[2]!.finish(third.index);
    await settled();
    expect(second.signals[0]!.aborted).toBe(true);
    second.done(2);
    await settled();
    expect(index.get().named).toBe(0);
    index.reset();
    expect(third.signals[0]!.aborted).toBe(true);
    third.done(2);
    await settled();
    expect(index.get().named).toBe(0);
  });
});

// A page deleted here must not be found until the next build (#1312).
describe('the phone’s search index and the changes waiting', () => {
  /** A session whose queue holds what the test says, and whose index names what waited as it was placed. */
  function queueing() {
    let entries: string[] = [];
    let heard = () => {};
    const builds: ((index: unknown) => void)[] = [];
    const reads: ((entries: string[]) => void)[] = [];
    let holding = false;
    let failing = false;
    const kept: unknown[] = [];
    const tools = {
      ctx: {
        keptContent: {
          spaceIds: () => [],
          queue: {
            drafts: async () => [],
            entriesOrFail: async () => {
              if (failing) throw new Error('Not listed');
              if (!holding) return entries;
              return new Promise<string[]>((resolve) => reads.push(resolve));
            },
            subscribe: (listener: () => void) => {
              heard = listener;
              return () => {};
            },
          },
        },
      },
      library: {
        indexSpaces: () => new Promise((resolve) => builds.push(resolve)),
        keptPages: (index: unknown) => (kept.push(index), { from: index }),
        updateIndex: async (_ctx: unknown, index: unknown) => index,
        asQueued: (built: { name: string }, waiting: string[]) =>
          waiting.length === 0 ? built : { name: `${built.name} but ${waiting.join(', ')}` },
        readWikilinksHere: () => [],
      },
      connection: { get: () => ({ online: true }), subscribe: () => () => {} },
      signedOut: () => {},
    };
    const queries = { getQueryCache: () => ({ subscribe: () => () => {} }) };
    const index = new PhoneIndex(() => tools as never, queries as never);
    return {
      index,
      builds,
      reads,
      kept,
      hold: () => void (holding = true),
      fail: (fails: boolean) => void (failing = fails),
      queue: (next: string[]) => {
        entries = next;
        heard();
      },
      shown: () => {
        const { indexing } = index.get();
        return indexing?.state === 'ready'
          ? (indexing.index as unknown as { name: string }).name
          : null;
      },
    };
  }

  it('shows each change at once, without a build, and builds from the index as built', async () => {
    const { index, builds, kept, queue, shown } = queueing();
    queue([]);
    index.want();
    queue(['a delete']);
    builds[0]!(plain('built'));
    await settled();
    expect(shown()).toBe('built but a delete');
    queue(['a move']);
    await settled();
    expect(shown()).toBe('built but a move');
    queue([]);
    await settled();
    expect(shown()).toBe('built');
    expect(builds).toHaveLength(1);
    queue(['a delete']);
    await settled();
    index.build();
    expect(kept.at(-1)).toMatchObject({ name: 'built' });
  });

  it('shows the latest of the changes, whichever read of them ends last', async () => {
    const { index, builds, reads, hold, queue, shown } = queueing();
    index.want();
    builds[0]!(plain('built'));
    await settled();
    hold();
    queue([]);
    queue([]);
    reads[1]!(['the latest']);
    await settled();
    reads[0]!(['one before']);
    await settled();
    expect(shown()).toBe('built but the latest');
  });

  it('keeps the changes last read while they can’t be listed, and reads them again (#1671)', async () => {
    vi.useFakeTimers();
    try {
      const { index, builds, fail, queue, shown } = queueing();
      queue(['a move']);
      index.want();
      builds[0]!(plain('built'));
      await vi.advanceTimersByTimeAsync(0);
      expect(shown()).toBe('built but a move');
      fail(true);
      queue(['a delete']);
      await vi.advanceTimersByTimeAsync(0);
      expect(shown()).toBe('built but a move');
      // The build that follows a change reads them too, and shows no fewer.
      await vi.advanceTimersByTimeAsync(1_000);
      builds[1]!(plain('built again'));
      await vi.advanceTimersByTimeAsync(0);
      expect(shown()).toBe('built again but a move');
      // Tried again and failed, nothing changed, so nothing is told.
      const told = vi.fn();
      const stop = index.subscribe(told);
      await vi.advanceTimersByTimeAsync(READ_AGAIN_MS * 3);
      expect(told).not.toHaveBeenCalled();
      stop();
      fail(false);
      await vi.advanceTimersByTimeAsync(READ_AGAIN_MS);
      expect(shown()).toBe('built again but a delete');
      // Read, it isn't read again; ended, nor after a failure.
      fail(true);
      queue([]);
      await vi.advanceTimersByTimeAsync(0);
      index.end();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reads them again after a failure, though an older read ends well after it (#1671)', async () => {
    vi.useFakeTimers();
    try {
      const { index, builds, reads, hold, fail, queue, shown } = queueing();
      index.want();
      builds[0]!(plain('built'));
      await vi.advanceTimersByTimeAsync(0);
      hold();
      queue([]);
      fail(true);
      queue([]);
      await vi.advanceTimersByTimeAsync(0);
      reads[0]!(['a move']);
      await vi.advanceTimersByTimeAsync(0);
      expect(shown()).toBe('built but a move');
      fail(false);
      await vi.advanceTimersByTimeAsync(READ_AGAIN_MS);
      reads.at(-1)!(['a delete']);
      await vi.advanceTimersByTimeAsync(0);
      expect(reads.length).toBeGreaterThan(1);
      expect(shown()).toBe('built but a delete');
      index.end();
    } finally {
      vi.useRealTimers();
    }
  });
});
