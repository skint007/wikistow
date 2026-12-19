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
  const queries = { getQueryCache: () => ({ subscribe: () => () => {} }) };
  const index = new PhoneIndex(() => tools as never, queries as never);
  return { index, builds };
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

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
    const { index, builds } = harness();
    let given: unknown = null;
    const latest = index.latest().then((built) => (given = built));
    expect(builds).toHaveLength(1);
    // Asked again while the first is built: once that one is built.
    index.build();
    builds[0]!.finish('first');
    await settled();
    expect(given).toBeNull();
    builds[1]!.finish('second');
    await latest;
    expect(given).toBe('second');
    // Built and nothing changed since: given at once, building nothing.
    expect(await index.latest()).toBe('second');
    expect(builds).toHaveLength(2);
    index.reset();
    const failing = index.latest();
    builds[2]!.finish(Promise.reject(new Error('no server')));
    await expect(failing).rejects.toThrow('no server');
    // Ended with the session: what still waits is refused.
    const waiting = index.latest();
    index.end();
    await expect(waiting).rejects.toThrow('The session ended');
  });
});
