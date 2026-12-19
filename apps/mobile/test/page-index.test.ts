import { describe, expect, it, vi } from 'vite-plus/test';

// The hook is React Navigation's, which Node doesn't load; the index itself needs none of it.
vi.mock('@react-navigation/native', () => ({ useFocusEffect: () => {} }));

const { PhoneIndex } = await import('../src/screens/page-index.ts');

type Build = {
  kept: unknown;
  signal: AbortSignal;
  finish: (index: unknown) => void;
};

/** A session's index whose builds wait until told, noting what each was given. */
function harness() {
  const builds: Build[] = [];
  const library = {
    indexSpaces: (_ctx: unknown, options: { kept: unknown; signal: AbortSignal }) =>
      new Promise((resolve) => {
        builds.push({ kept: options.kept, signal: options.signal, finish: resolve });
      }),
    keptPages: (index: unknown) => ({ from: index }),
    updateIndex: async (_ctx: unknown, index: unknown) => index,
    readWikilinksHere: () => [],
  };
  const tools = {
    ctx: {},
    library,
    connection: { get: () => ({ online: true }), subscribe: () => () => {} },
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
  return { list: () => [entry], linksTo: () => [], page: () => entry };
};
/** Which made index a plugin was given. */
const named = (index: unknown) => (index as ReturnType<typeof made>).list()[0]!.pageId;

describe('the phone’s search index, reset', () => {
  it('gives up a build under way, and what it built never shows', async () => {
    const { index, builds } = harness();
    index.want();
    expect(builds).toHaveLength(1);
    index.reset();
    expect(builds[0]!.signal.aborted).toBe(true);
    // Built afresh at once, as it is wanted.
    expect(builds).toHaveLength(2);
    builds[0]!.finish('before');
    await settled();
    expect(index.get().indexing).toEqual({ state: 'building' });
    builds[1]!.finish('after');
    await settled();
    expect(index.get().indexing).toMatchObject({ state: 'ready', index: 'after' });
  });

  it('takes nothing again from the index built before it', async () => {
    const { index, builds } = harness();
    const stop = index.want();
    builds[0]!.finish('before');
    await settled();
    // A later build reads again what the last one read.
    index.build();
    expect(builds[1]!.kept).toEqual({ from: 'before' });
    builds[1]!.finish('before');
    await settled();
    stop();
    index.reset();
    // Not wanted: nothing is shown, and it builds from nothing when next wanted.
    expect(index.get().indexing).toBeNull();
    expect(builds).toHaveLength(2);
    index.want();
    expect(builds[2]!.kept).toBeNull();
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
