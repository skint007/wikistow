import {
  FolderId,
  generateIdentity,
  IdentityId,
  InstallationId,
  keyHash,
  PageId,
  RevisionId,
  SpaceId,
  TrustStore,
  type ClientContext,
  type IndexedText,
  type searchOperations,
} from '@wikistow/client';
import { QueryClient, QueryObserver, type QueryKey } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { GATHER_MS, KEEP_AT_MOST_MS } from '../src/data/index-tracker.ts';

type SearchPage = searchOperations.SearchPage;
type Changes = searchOperations.IndexChanges;

const home = SpaceId.parse('home');
const work = SpaceId.parse('work');

// The index's own query function runs against these: each page as the
// server lists it, by space and page, and what each update was asked.
const client = vi.hoisted(() => ({
  server: new Map<string, { doc: unknown; content: unknown }>(),
  updates: [] as unknown[],
  built: [] as string[],
  failNext: false,
  // A page the index lacks can be read from what's kept now, once `keptWaits` ends.
  readsMore: null as unknown,
  keptWaits: Promise.resolve(),
  // The next update waits until it is given up.
  slowNext: false,
  keepSearchIndex: vi.fn(),
  // The pages of each index sealed, to be kept.
  sealed: [] as string[][],
}));
const listed = () => [...client.server.values()] as { doc: SearchPage; content: IndexedText }[];

vi.mock('@wikistow/client', async (actual) => {
  const real = await actual<typeof import('@wikistow/client')>();
  const ops = real.searchOperations;
  return {
    ...real,
    searchOperations: {
      ...ops,
      indexSpaces: async (_ctx: unknown, { from }: { from: 'server' | 'kept' }) => {
        client.built.push(from);
        const index = new ops.PageIndex();
        for (const { doc, content } of listed()) index.addText(doc, content);
        return index;
      },
      withKeptNow: async (_ctx: unknown, index: searchOperations.PageIndex) => {
        await client.keptWaits;
        const more = client.readsMore as [SearchPage, IndexedText] | null;
        return more ? index.with([more]) : index;
      },
      // As the client's, for the spaces named; saves aren't put in.
      updateIndex: async (
        _ctx: unknown,
        index: searchOperations.PageIndex,
        changes: Changes,
        { signal }: { signal?: AbortSignal } = {},
      ) => {
        client.updates.push(changes);
        if (client.slowNext) {
          client.slowNext = false;
          await new Promise((_, reject) =>
            signal?.addEventListener('abort', () => reject(new ops.IndexAbandoned())),
          );
        }
        if (client.failNext) {
          client.failNext = false;
          throw new Error('offline');
        }
        const spaces = changes.spaces === 'all' ? [home, work] : changes.spaces;
        const pages: [SearchPage, IndexedText][] = listed()
          .filter(({ doc }) => spaces.includes(doc.spaceId))
          .map(({ doc, content }) => [doc, content]);
        return index.with(pages, { spaces: changes.spaces === 'all' ? 'all' : spaces });
      },
      sealKept: (_ctx: unknown, kept: searchOperations.KeptPages) => {
        client.sealed.push([...kept.values()].map(({ pageId }) => pageId).sort());
        return new Uint8Array([1]);
      },
      openKept: () => null,
    },
  };
});

// A device that keeps the index, as the desktop app with a trusted keyring
// does with Every page, with nothing kept yet.
vi.mock('../src/data/index-file', () => ({
  searchIndexFile: async () => ({ read: async () => null, write: client.keepSearchIndex }),
}));

const { builtFromKept, searchIndexChanged, searchIndexQuery } =
  await import('../src/data/queries.ts');
const { connection } = await import('../src/data/connection.ts');

vi.stubGlobal('__APP_VERSION__', 'test');

// The index's key, with builds this test finishes by hand: each resolves
// when `finish` is called, and `aborted` says whether React Query gave up on it.
function harness() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  // Untyped, so the builds can give numbers.
  const queryKey: QueryKey = searchIndexQuery({} as ClientContext, queryClient).queryKey;
  const builds: { finish: () => void; aborted: () => boolean }[] = [];
  const queryFn = ({ signal }: { signal: AbortSignal }) =>
    new Promise<number>((resolve) => {
      const build = builds.length + 1;
      builds.push({ finish: () => resolve(build), aborted: () => signal.aborted });
    });
  queryClient.setQueryDefaults(queryKey, { queryFn: queryFn as never, staleTime: 60_000 });
  return { queryClient, queryKey, builds };
}

// Timers are the test's: changes gather for `GATHER_MS` while the index is shown.
const settled = () => vi.advanceTimersByTimeAsync(0);
const gathered = () => vi.advanceTimersByTimeAsync(GATHER_MS);

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

// How the index's changes reach its query (`trackerOf`): the timing is
// `index-tracker.test.ts`'s; this is what React Query does with them.
describe('a change to the search index', () => {
  it('follows a build already running with another, without cancelling it', async () => {
    const { queryClient, queryKey, builds } = harness();
    const stop = new QueryObserver(queryClient, { queryKey }).subscribe(() => {});
    await settled();
    expect(builds).toHaveLength(1);
    // Saves while it builds share one more build, which starts once it's done.
    searchIndexChanged(queryClient);
    searchIndexChanged(queryClient);
    searchIndexChanged(queryClient);
    await gathered();
    expect(builds).toHaveLength(1);
    builds[0]?.finish();
    await settled();
    expect(builds[0]?.aborted()).toBe(false);
    expect(builds).toHaveLength(2);
    builds[1]?.finish();
    await settled();
    expect(queryClient.getQueryData(queryKey)).toBe(2);
    expect(builds).toHaveLength(2);
    stop();
  });

  it('leaves it stale, for when it is next shown, when a build running is shown by nothing', async () => {
    const { queryClient, queryKey, builds } = harness();
    // As a component with `enabled: false` leaves a build it started.
    const fetching = queryClient.fetchQuery({ queryKey });
    await settled();
    searchIndexChanged(queryClient);
    builds[0]?.finish();
    await fetching;
    await settled();
    expect(builds).toHaveLength(1);
    expect(queryClient.getQueryCache().find({ queryKey })?.isStale()).toBe(true);
  });

  it('only marks it stale when nothing builds or shows it', async () => {
    const { queryClient, queryKey, builds } = harness();
    queryClient.setQueryData(queryKey, 0);
    searchIndexChanged(queryClient);
    await settled();
    expect(builds).toHaveLength(0);
    expect(queryClient.getQueryCache().find({ queryKey })?.isStale()).toBe(true);
  });
});

/** A page on the server. */
function put(spaceId: SpaceId, id: string, revisionId: string) {
  const doc: SearchPage = {
    spaceId,
    pageId: PageId.parse(id),
    revisionId: RevisionId.parse(revisionId),
    parentId: FolderId.parse('recipes'),
    folderIds: [FolderId.parse('recipes')],
    path: ['Home', 'Recipes'],
    draft: true,
    unpublished: false,
  };
  client.server.set(`${spaceId}/${id}`, { doc, content: { title: id, text: id } });
  return doc;
}

/**
 * The index's own query, shown, for a session whose cache is at
 * `revisions.generation`, with `drafts` waiting in its queue.
 */
async function shownIndex(
  drafts: searchOperations.SavedVersion[] = [],
  given: Partial<ClientContext> = {},
) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const revisions = { generation: 0 };
  // What sealing checks of a session: its cache, cleared at a lock or access change.
  const keptContent = drafts.length > 0 ? { queue: { drafts: async () => drafts } } : undefined;
  const trust = new TrustStore(InstallationId.parse('test'));
  const ctx = { revisions, keptContent, trust, ...given } as unknown as ClientContext;
  const options = searchIndexQuery(ctx, queryClient);
  const stop = new QueryObserver(queryClient, options).subscribe(() => {});
  await settled();
  return { queryClient, options, stop, revisions, ctx, trust };
}

// How the index's query function uses what changed: what it puts back,
// what it forgets, and when it is kept.
describe('the index’s query', () => {
  beforeEach(() => {
    client.server.clear();
    client.updates = [];
    client.built = [];
    client.failNext = false;
    client.readsMore = null;
    client.keptWaits = Promise.resolve();
    client.slowNext = false;
    client.keepSearchIndex.mockReset().mockResolvedValue(undefined);
    client.sealed = [];
    put(home, 'soup', 'r1');
    put(work, 'notes', 'r2');
  });

  it('is built online with the drafts waiting on this device, as an update’s listing takes them (#453)', async () => {
    const waiting = {
      spaceId: home,
      pageId: PageId.parse('soup'),
      basedOn: RevisionId.parse('r1'),
      revisionId: RevisionId.parse('r1'),
      payload: { title: 'soup', markdown: 'typed words', extensions: {} },
    };
    const { stop } = await shownIndex([waiting]);
    expect(client.updates).toEqual([{ spaces: [], saved: [waiting] }]);
    stop();
  });

  it('goes by what’s kept, and keeps nothing, while the contacts kept are out of date (#1560)', async () => {
    const outdated = new TrustStore(InstallationId.parse('test'));
    outdated.goByOwn([]);
    const { queryClient, options, stop, ctx } = await shownIndex([], {
      trust: outdated,
    });
    expect(client.built).toEqual(['kept']);
    const index = queryClient.getQueryData<searchOperations.PageIndex>(options.queryKey)!;
    expect(builtFromKept(index)).toBe(true);
    // Updated meanwhile, as when the connection is back: still by what's kept.
    await queryClient.refetchQueries({ queryKey: options.queryKey });
    expect(client.updates).toEqual([]);
    expect(builtFromKept(index)).toBe(true);
    // Confirmed: a store by the record served.
    ctx.trust = new TrustStore(InstallationId.parse('test'));
    searchIndexChanged(queryClient);
    await gathered();
    expect(client.updates).toHaveLength(1);
    expect(builtFromKept(queryClient.getQueryData(options.queryKey)!)).toBe(false);
    stop();
  });

  it('puts back what a failed update took, and forgets it all when the vault locks', async () => {
    const { queryClient, options, stop } = await shownIndex();
    client.failNext = true;
    searchIndexChanged(queryClient, { spaces: [work] });
    await gathered();
    searchIndexChanged(queryClient, { spaces: [home] });
    await gathered();
    // Locked with a change noted: it goes with the index.
    searchIndexChanged(queryClient, { spaces: [work] });
    const index = queryClient.getQueryData(options.queryKey);
    stop();
    queryClient.removeQueries();
    queryClient.setQueryData(options.queryKey, index);
    const again = new QueryObserver(queryClient, options).subscribe(() => {});
    searchIndexChanged(queryClient, { spaces: [home] });
    await gathered();
    expect(client.updates.map((changes) => (changes as Changes).spaces)).toEqual([
      [work],
      [work, home],
      [home],
    ]);
    again();
  });

  it('keeps no draft’s text from an update given up as nothing shows it, only its space', async () => {
    const { queryClient, options, stop } = await shownIndex();
    client.slowNext = true;
    searchIndexChanged(queryClient, {
      saved: {
        ...put(home, 'soup', 'own-1'),
        basedOn: RevisionId.parse('r1'),
        payload: { title: 'soup', markdown: 'given up words', extensions: {} },
      },
    });
    await gathered();
    // Navigated away while it updated: React Query gives it up.
    stop();
    await settled();
    const again = new QueryObserver(queryClient, options).subscribe(() => {});
    await gathered();
    expect(
      client.updates.map((changes) => {
        const { spaces, saved = [] } = changes as Changes;
        return [spaces, saved.map(({ revisionId }) => revisionId)];
      }),
    ).toEqual([
      [[], ['own-1']],
      [[home], []],
    ]);
    again();
  });

  it('is kept at once when an update lets a version go, but not by a session since cleared', async () => {
    const { queryClient, stop, revisions } = await shownIndex();
    // The first build, kept at once.
    expect(client.keepSearchIndex).toHaveBeenCalledTimes(1);
    // Access lost to a page: it leaves the file with the update.
    client.server.delete(`${home}/soup`);
    searchIndexChanged(queryClient, { spaces: [home] });
    await vi.advanceTimersByTimeAsync(GATHER_MS + 1);
    expect(client.keepSearchIndex).toHaveBeenCalledTimes(2);
    // A page added only adds, and waits to be kept with others; `refreshAccess`
    // clears the session's cache meanwhile, and its fresh build is kept on its own.
    put(work, 'plans', 'r3');
    searchIndexChanged(queryClient, { spaces: [work] });
    await gathered();
    revisions.generation += 1;
    await vi.advanceTimersByTimeAsync(KEEP_AT_MOST_MS);
    expect(client.keepSearchIndex).toHaveBeenCalledTimes(2);
    stop();
  });

  it('is kept again at once without what a key declined on another device signed (#1559)', async () => {
    const { public: sam } = generateIdentity({ kind: 'human', id: IdentityId.parse('sam') });
    const signed = { authorId: sam.id, keyVersion: sam.keyVersion, signer: keyHash(sam) };
    const soup = client.server.get(`${home}/soup`)!;
    soup.content = { ...(soup.content as IndexedText), signed };
    const { queryClient, options, stop, trust } = await shownIndex();
    await vi.advanceTimersByTimeAsync(1);
    expect(client.sealed).toEqual([['notes', 'soup']]);
    // A decline that touches nothing it holds writes nothing.
    trust.declineKey(generateIdentity({ id: IdentityId.parse('gus'), kind: 'human' }).public);
    await vi.advanceTimersByTimeAsync(KEEP_AT_MOST_MS);
    expect(client.sealed).toHaveLength(1);
    trust.declineKey(sam);
    await vi.advanceTimersByTimeAsync(1);
    expect(client.sealed.slice(1)).toEqual([['notes']]);
    // Nothing was built again for it.
    expect(client.updates).toEqual([]);
    expect(queryClient.getQueryData(options.queryKey)).toBeDefined();
    stop();
  });

  it('takes in, offline, a page it lacks once it can be read, and loses no draft saved as it looks (#2017)', async () => {
    connection.lost();
    try {
      const { queryClient, options, stop } = await shownIndex();
      const index = () => queryClient.getQueryData<searchOperations.PageIndex>(options.queryKey)!;
      const first = index();
      await queryClient.refetchQueries({ queryKey: options.queryKey });
      expect(index()).toBe(first);

      const late = put(home, 'late', 'r3');
      client.readsMore = [late, { title: 'late', text: 'late' }];
      await queryClient.refetchQueries({ queryKey: options.queryKey });
      expect(index().page(home, late.pageId)).toBeDefined();
      // Not built again, and still by what's kept alone: never sealed.
      expect(client.built).toEqual(['kept']);
      expect(builtFromKept(index())).toBe(true);
      await vi.advanceTimersByTimeAsync(KEEP_AT_MOST_MS);
      expect(client.sealed).toEqual([]);

      // A save noted as it looks, which is then given up as the page is left.
      let found = () => {};
      client.keptWaits = new Promise((resolve) => (found = resolve));
      void queryClient.refetchQueries({ queryKey: options.queryKey });
      await settled();
      const saved = {
        spaceId: home,
        pageId: PageId.parse('soup'),
        basedOn: RevisionId.parse('r1'),
        revisionId: RevisionId.parse('r1'),
        payload: { title: 'soup', markdown: 'typed words', extensions: {} },
      };
      searchIndexChanged(queryClient, { saved });
      stop();
      const again = new QueryObserver(queryClient, options).subscribe(() => {});
      found();
      await gathered();
      await queryClient.refetchQueries({ queryKey: options.queryKey });
      expect(client.updates).toEqual([{ spaces: [], saved: [saved] }]);
      again();
    } finally {
      connection.heard();
    }
  });

  it('takes a draft waiting here, offline, that is no longer noted (#2017)', async () => {
    connection.lost();
    try {
      const draft = (id: string, revisionId: string) => ({
        spaceId: home,
        pageId: PageId.parse(id),
        basedOn: RevisionId.parse(revisionId),
        revisionId: RevisionId.parse(revisionId),
        payload: { title: id, markdown: 'typed words', extensions: {} },
      });
      const waiting = [draft('elsewhere', 'r9')];
      const { queryClient, options, stop } = await shownIndex(waiting);
      expect(client.updates).toEqual([]);
      const soup = draft('soup', 'r1');
      waiting.push(soup);
      await queryClient.refetchQueries({ queryKey: options.queryKey });
      expect(client.updates).toEqual([{ spaces: [], saved: [soup] }]);
      stop();
    } finally {
      connection.heard();
    }
  });

  it('is kept once whole after one built offline, though nothing changed (#1559)', async () => {
    connection.lost();
    try {
      const { queryClient, stop } = await shownIndex();
      await vi.advanceTimersByTimeAsync(KEEP_AT_MOST_MS);
      expect(client.sealed).toEqual([]);
      connection.heard();
      searchIndexChanged(queryClient);
      await vi.advanceTimersByTimeAsync(GATHER_MS + 1);
      expect(client.sealed).toEqual([['notes', 'soup']]);
      // And only then: the next update that finds nothing changed keeps nothing.
      searchIndexChanged(queryClient);
      await vi.advanceTimersByTimeAsync(KEEP_AT_MOST_MS);
      expect(client.sealed).toHaveLength(1);
      stop();
    } finally {
      connection.heard();
    }
  });
});
